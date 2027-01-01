import {
  DEFAULT_CONTINUE_INSTRUCTION,
  DEFAULT_HANDOFF_INSTRUCTION,
  DEFAULT_RESUME_INSTRUCTION,
  DEFAULT_START_INSTRUCTION,
  type InstructionKind,
  isValidStoredInstruction,
  parseResumeMigrationNotice,
  type ResumeMigrationNotice,
  resolveInstruction,
  validateInstruction,
} from '@shared/contracts/action-instructions-contract'
import { DEFAULT_MAIN_BRANCHES, mainBranchesError, parseMainBranches } from '@shared/git-branches'
import type { AppApi } from '@shared/ipc-contract'
import { APP_STATE_KEY, projectMainBranchesKey } from '@shared/ipc-contract'
import { createContext, useContext } from 'react'
import { useStore } from 'zustand'
import { createStore } from 'zustand/vanilla'
import {
  DEFAULT_ACTION_BAR_LAYOUT,
  invalidStoredActionBarLayout,
  resolveActionBarLayout,
  validateActionBarLayout,
} from '../lib/action-bar-layout'
import { errorMessage } from '../lib/app-error-message'
import {
  ATTENTION_SETTING_KEYS,
  type AttentionSettings,
  DEFAULT_ATTENTION_SETTINGS,
  parseAttentionSettings,
} from '../lib/attention-settings'
import {
  DEFAULT_SSH_TILE_TEMPLATE,
  invalidStoredSshTileTemplate,
  resolveSshTileTemplate,
  validateSshTileTemplate,
} from '../lib/ssh-tile-template'
import { TERMINAL_COPY_ALL_NORMAL_BUFFER_STORAGE_KEY } from '../lib/terminal-copy-all'
import {
  DEFAULT_TERMINAL_FONT_FAMILIES,
  parseTerminalFontFamilies,
  parseTerminalFontSize,
  TERMINAL_FONT_FAMILIES_STORAGE_KEY,
  TERMINAL_FONT_SIZE_STORAGE_KEY,
  type TerminalFontFamilies,
} from '../lib/terminal-font'
import { TERMINAL_CTRL_V_PASTE_STORAGE_KEY } from '../lib/terminal-paste'
import {
  DEFAULT_THEME_ID,
  QUICK_THEME_SWITCH_STORAGE_KEY,
  resolveStoredThemeId,
  THEME_STORAGE_KEY,
  type ThemeId,
} from '../lib/theme'

export const MASCOT_VISIBLE_STORAGE_KEY = 'nekode.mascot-visible.v1'
export const TERMINAL_ACTIONS_VISIBLE_STORAGE_KEY = 'nekode.terminal-actions-visible.v1'
export const TERMINAL_KEYPAD_VISIBLE_STORAGE_KEY = 'nekode.terminal-keypad-visible.v1'
export const CONTEXT_USAGE_VISIBLE_STORAGE_KEY = 'nekode.context-usage-visible.v1'
export const HTML_PREVIEW_STORAGE_KEY = 'nekode.html-preview.v1'
export type HtmlPreviewMode = 'browser' | 'window'

export const SESSION_GROUPS_STORAGE_KEY = 'nekode.session-groups.v1'

/** How the Sessions view joins the sessions of one project (spec left-panel). */
export type SessionGroups = 'line' | 'box'

/** Result of saving a list of main branches; the message stands under its field. */
export type MainBranchesSave = { ok: true } | { ok: false; invalid: boolean; message: string }

interface SettingsState {
  // Device-local settings in localStorage: read once when the store is
  // created (the first App render) and written synchronously on change.
  theme: ThemeId
  themeError: string | null
  quickThemeSwitch: boolean
  quickThemeSwitchError: string | null
  terminalFontSize: number | null
  terminalFontSizeError: string | null
  terminalFontFamilies: TerminalFontFamilies
  terminalFontError: string | null
  terminalCtrlVPaste: boolean
  terminalPasteError: string | null
  /** "Copy all output" copies the normal buffer even while a full-screen program runs. */
  terminalCopyAllNormalBuffer: boolean
  terminalCopyAllError: string | null
  terminalActionsVisible: boolean
  terminalActionsError: string | null
  terminalKeypadVisible: boolean
  terminalKeypadError: string | null
  contextUsageVisible: boolean
  contextUsageError: string | null
  htmlPreviewMode: HtmlPreviewMode
  htmlPreviewError: string | null
  sessionGroups: SessionGroups
  sessionGroupsError: string | null
  mascotVisible: boolean
  mascotError: string | null
  // App-global settings in app_state: defaults until hydrate() resolves,
  // written best-effort on change (failures go to the shell notice).
  /** Handoff/Resume delivery (spec handoff-resume-flow): off pastes into the terminal without submitting. */
  autoSendHandoff: boolean
  /** Effective multiline Handoff instruction shared by every project (NEKODE-172). */
  handoffInstruction: string
  /** Visible warning when the stored Handoff instruction is invalid and the default is used. */
  handoffInstructionError: string | null
  /** Effective multiline Continue instruction shared by every project (NEKODE-172). */
  continueInstruction: string
  /** Visible warning when the stored Continue instruction is invalid and the default is used. */
  continueInstructionError: string | null
  /** Effective multiline Start instruction shared by every project (NEKODE-187). */
  startInstruction: string
  /** Visible warning when the stored Start instruction is invalid and the default is used. */
  startInstructionError: string | null
  /** Effective multiline Resume instruction shared by every project (NEKODE-187). */
  resumeInstruction: string
  /** Visible warning when the stored Resume instruction is invalid and the default is used. */
  resumeInstructionError: string | null
  /** Differing pre-NEKODE-187 template prompts kept for copying until dismissed. */
  resumeMigrationNotice: ResumeMigrationNotice | null
  /** Ctrl+Tab chat switching (NEKODE-2): enabled unless explicitly turned off. */
  chatSwitchEnabled: boolean
  /** Attention alert settings (attention-alert-settings spec): all four default on. */
  attentionSettings: AttentionSettings
  /** Effective SSH session tile second line (spec ssh-session-tile-format). */
  sshTileTemplate: string
  /** Visible warning when the stored SSH tile template is invalid and the default is used. */
  sshTileTemplateError: string | null
  /** Effective action row layout template (spec action-bar-layout). */
  actionBarLayout: string
  /** Visible warning when the stored action bar layout is invalid and the default is used. */
  actionBarLayoutError: string | null
  /** Main branches of the app (spec left-panel, Project row), separated with commas. */
  mainBranches: string
  /** Visible warning when the stored list could not be used and the default is. */
  mainBranchesError: string | null
  /** Lists of single projects; missing or empty means the app list. */
  projectMainBranches: Readonly<Record<string, string>>
  /** Visible warnings for stored project lists that could not be used. */
  projectMainBranchesErrors: Readonly<Record<string, string>>
}

interface SettingsActions {
  setTheme: (theme: ThemeId) => void
  setQuickThemeSwitch: (enabled: boolean) => void
  setTerminalFontSize: (size: number | null) => void
  setTerminalFontFamilies: (families: TerminalFontFamilies) => void
  setTerminalCtrlVPaste: (enabled: boolean) => void
  setTerminalCopyAllNormalBuffer: (enabled: boolean) => void
  setTerminalActionsVisible: (visible: boolean) => void
  setTerminalKeypadVisible: (visible: boolean) => void
  setContextUsageVisible: (visible: boolean) => void
  setHtmlPreviewMode: (mode: HtmlPreviewMode) => void
  setSessionGroups: (groups: SessionGroups) => void
  toggleMascot: () => void
  setAutoSendHandoff: (next: boolean) => void
  /** Returns a validation message and writes nothing, or null after saving. */
  setHandoffInstruction: (next: string) => string | null
  resetHandoffInstruction: () => void
  setContinueInstruction: (next: string) => string | null
  resetContinueInstruction: () => void
  setStartInstruction: (next: string) => string | null
  resetStartInstruction: () => void
  setResumeInstruction: (next: string) => string | null
  resetResumeInstruction: () => void
  dismissResumeMigrationNotice: () => void
  setChatSwitchEnabled: (next: boolean) => void
  setAttentionSetting: (key: keyof AttentionSettings, next: boolean) => void
  /** Returns a validation message and writes nothing, or null after saving. */
  setSshTileTemplate: (next: string) => string | null
  resetSshTileTemplate: () => void
  /** Returns a validation message and writes nothing, or null after saving. */
  setActionBarLayout: (next: string) => string | null
  resetActionBarLayout: () => void
  /**
   * Stores the list of a project, or of the app for null; an empty text removes
   * it. The Projects list changes only after a successful write.
   */
  saveMainBranches: (projectId: string | null, text: string) => Promise<MainBranchesSave>
  /** Loads the lists of the projects that have none loaded yet. */
  loadProjectMainBranches: (projectIds: string[]) => void
  /** Loads the app_state settings once; the returned function drops late results. */
  hydrate: () => () => void
}

export type SettingsStore = SettingsState & SettingsActions

export interface SettingsPersistence {
  app: Pick<AppApi, 'state'>
  /** Shows a load or save failure on the shell notice banner. */
  reportError: (message: string) => void
}

function readLocalSettings(): Omit<
  SettingsState,
  | 'autoSendHandoff'
  | 'handoffInstruction'
  | 'handoffInstructionError'
  | 'continueInstruction'
  | 'continueInstructionError'
  | 'startInstruction'
  | 'startInstructionError'
  | 'resumeInstruction'
  | 'resumeInstructionError'
  | 'resumeMigrationNotice'
  | 'chatSwitchEnabled'
  | 'attentionSettings'
  | 'sshTileTemplate'
  | 'sshTileTemplateError'
  | 'actionBarLayout'
  | 'actionBarLayoutError'
  | 'mainBranches'
  | 'mainBranchesError'
  | 'projectMainBranches'
  | 'projectMainBranchesErrors'
> {
  let mascotVisible = true
  let mascotError: string | null = null
  try {
    mascotVisible = localStorage.getItem(MASCOT_VISIBLE_STORAGE_KEY) !== '0'
  } catch {
    mascotError = 'Failed to load the mascot setting.'
  }
  let theme: ThemeId = DEFAULT_THEME_ID
  let themeError: string | null = null
  try {
    theme = resolveStoredThemeId(localStorage.getItem(THEME_STORAGE_KEY))
  } catch {
    themeError = 'Failed to load the saved theme.'
  }
  let quickThemeSwitch = false
  let quickThemeSwitchError: string | null = null
  try {
    quickThemeSwitch = localStorage.getItem(QUICK_THEME_SWITCH_STORAGE_KEY) === '1'
  } catch {
    quickThemeSwitchError = 'Failed to load the quick theme switch setting.'
  }
  let terminalFontSize: number | null = null
  try {
    terminalFontSize = parseTerminalFontSize(localStorage.getItem(TERMINAL_FONT_SIZE_STORAGE_KEY))
  } catch {
    // A failed read keeps the default size without an error (as before stores).
  }
  let terminalFontFamilies = DEFAULT_TERMINAL_FONT_FAMILIES
  let terminalFontError: string | null = null
  try {
    terminalFontFamilies = parseTerminalFontFamilies(
      localStorage.getItem(TERMINAL_FONT_FAMILIES_STORAGE_KEY),
    )
  } catch {
    terminalFontError = 'Failed to load the saved terminal fonts.'
  }
  let terminalCtrlVPaste = true
  let terminalPasteError: string | null = null
  try {
    terminalCtrlVPaste = localStorage.getItem(TERMINAL_CTRL_V_PASTE_STORAGE_KEY) !== '0'
  } catch {
    terminalPasteError = 'Failed to load the saved terminal paste setting.'
  }
  let terminalCopyAllNormalBuffer = false
  let terminalCopyAllError: string | null = null
  try {
    terminalCopyAllNormalBuffer =
      localStorage.getItem(TERMINAL_COPY_ALL_NORMAL_BUFFER_STORAGE_KEY) === '1'
  } catch {
    terminalCopyAllError = 'Failed to load the terminal copy setting.'
  }
  let terminalActionsVisible = true
  let terminalActionsError: string | null = null
  try {
    terminalActionsVisible = localStorage.getItem(TERMINAL_ACTIONS_VISIBLE_STORAGE_KEY) !== '0'
  } catch {
    terminalActionsError = 'Failed to load the terminal actions setting.'
  }
  let terminalKeypadVisible = false
  let terminalKeypadError: string | null = null
  try {
    terminalKeypadVisible = localStorage.getItem(TERMINAL_KEYPAD_VISIBLE_STORAGE_KEY) === '1'
  } catch {
    terminalKeypadError = 'Failed to load the terminal keyboard buttons setting.'
  }
  let contextUsageVisible = false
  let contextUsageError: string | null = null
  try {
    contextUsageVisible = localStorage.getItem(CONTEXT_USAGE_VISIBLE_STORAGE_KEY) === '1'
  } catch {
    contextUsageError = 'Failed to load the session context usage setting.'
  }
  let htmlPreviewMode: HtmlPreviewMode = 'browser'
  let htmlPreviewError: string | null = null
  try {
    if (localStorage.getItem(HTML_PREVIEW_STORAGE_KEY) === 'window') htmlPreviewMode = 'window'
  } catch {
    htmlPreviewError = 'Failed to load the HTML preview setting.'
  }
  let sessionGroups: SessionGroups = 'line'
  let sessionGroupsError: string | null = null
  try {
    if (localStorage.getItem(SESSION_GROUPS_STORAGE_KEY) === 'box') sessionGroups = 'box'
  } catch {
    sessionGroupsError = 'Failed to load the session groups setting.'
  }
  return {
    theme,
    themeError,
    quickThemeSwitch,
    quickThemeSwitchError,
    terminalFontSize,
    terminalFontSizeError: null,
    terminalFontFamilies,
    terminalFontError,
    terminalCtrlVPaste,
    terminalPasteError,
    terminalCopyAllNormalBuffer,
    terminalCopyAllError,
    terminalActionsVisible,
    terminalActionsError,
    terminalKeypadVisible,
    terminalKeypadError,
    contextUsageVisible,
    contextUsageError,
    htmlPreviewMode,
    htmlPreviewError,
    sessionGroups,
    sessionGroupsError,
    mascotVisible,
    mascotError,
  }
}

/** The first failed device-local setting shown in App Settings. */
export function settingsError(state: SettingsState): string | null {
  return (
    state.themeError ??
    state.quickThemeSwitchError ??
    state.terminalPasteError ??
    state.terminalCopyAllError ??
    state.terminalActionsError ??
    state.terminalKeypadError ??
    state.contextUsageError ??
    state.htmlPreviewError ??
    state.sessionGroupsError ??
    state.terminalFontError ??
    state.terminalFontSizeError
  )
}

function nextListText(projectId: string | null): string {
  return projectId === null
    ? 'The default list is used until you save a valid one.'
    : 'The App Settings list is used until you save a valid one.'
}

function mainBranchesUpdate(
  state: SettingsState,
  projectId: string | null,
  list: string,
  error: string | null,
): Partial<SettingsState> {
  if (projectId === null) {
    return {
      mainBranches: list.trim().length === 0 ? DEFAULT_MAIN_BRANCHES : list,
      mainBranchesError: error,
    }
  }
  const { [projectId]: _previous, ...errors } = state.projectMainBranchesErrors
  return {
    projectMainBranches: { ...state.projectMainBranches, [projectId]: list },
    projectMainBranchesErrors: error === null ? errors : { ...errors, [projectId]: error },
  }
}

export function createSettingsStore({ app, reportError }: SettingsPersistence) {
  function save(key: string, next: boolean, failure: string): void {
    void app.state.set(key, next ? '1' : '0').catch((error: unknown) => {
      reportError(errorMessage(error, failure))
    })
  }

  function saveInstructionText(
    key: string,
    next: string,
    previous: string,
    accept: (value: string, error: string | null) => void,
    failure: string,
  ): void {
    void app.state.set(key, next).catch((error: unknown) => {
      // A failed write restores the previously effective text and reports it.
      accept(previous, null)
      reportError(errorMessage(error, failure))
    })
  }

  // An invalid stored multiline instruction falls back to the built-in default
  // and reports it in the Instructions tab; it is never silently replaced.
  function invalidInstruction(
    label: string,
    stored: string | null,
    kind: InstructionKind = 'handoff',
  ): string | null {
    return stored !== null && stored.trim().length > 0 && !isValidStoredInstruction(stored, kind)
      ? `The saved ${label} instruction is invalid. The default is used until you save a valid instruction.`
      : null
  }

  function applyInstruction(
    key: string,
    next: string,
    previous: string,
    accept: (value: string, error: string | null) => void,
    failure: string,
    kind: InstructionKind = 'handoff',
  ): string | null {
    const checked = validateInstruction(next, kind)
    if (!checked.ok) return checked.message
    accept(checked.value, null)
    saveInstructionText(key, checked.value, previous, accept, failure)
    return null
  }

  // A load that ends after a save must not bring the replaced list back.
  const savedMainBranches = new Set<string>()
  const requestedProjects = new Set<string>()

  function mainBranchesKey(projectId: string | null): string {
    return projectId === null ? APP_STATE_KEY.mainBranches : projectMainBranchesKey(projectId)
  }

  // A list that cannot be read or used counts as empty, which means the next
  // list, and its settings page says so.
  async function loadMainBranches(
    projectId: string | null,
    accept: (list: string, error: string | null) => void,
  ): Promise<void> {
    const key = mainBranchesKey(projectId)
    let list = ''
    let error: string | null = null
    try {
      list = (await app.state.get(key)) ?? ''
      if (mainBranchesError(list) !== null) {
        list = ''
        error = `The saved list is invalid. ${nextListText(projectId)}`
      }
    } catch (cause) {
      error = `${errorMessage(cause, 'Failed to load the main branches.')} ${nextListText(projectId)}`
      // The next change of the project list tries again.
      if (projectId !== null) requestedProjects.delete(projectId)
    }
    if (!savedMainBranches.has(key)) accept(list, error)
  }

  return createStore<SettingsStore>()((set, get) => ({
    ...readLocalSettings(),
    autoSendHandoff: false,
    handoffInstruction: DEFAULT_HANDOFF_INSTRUCTION,
    handoffInstructionError: null,
    continueInstruction: DEFAULT_CONTINUE_INSTRUCTION,
    continueInstructionError: null,
    startInstruction: DEFAULT_START_INSTRUCTION,
    startInstructionError: null,
    resumeInstruction: DEFAULT_RESUME_INSTRUCTION,
    resumeInstructionError: null,
    resumeMigrationNotice: null,
    chatSwitchEnabled: true,
    attentionSettings: DEFAULT_ATTENTION_SETTINGS,
    sshTileTemplate: DEFAULT_SSH_TILE_TEMPLATE,
    sshTileTemplateError: null,
    actionBarLayout: DEFAULT_ACTION_BAR_LAYOUT,
    actionBarLayoutError: null,
    mainBranches: DEFAULT_MAIN_BRANCHES,
    mainBranchesError: null,
    projectMainBranches: {},
    projectMainBranchesErrors: {},

    setTheme: (theme) => {
      try {
        localStorage.setItem(THEME_STORAGE_KEY, theme)
        set({ theme, themeError: null })
      } catch {
        set({ themeError: 'Failed to save the theme.' })
      }
    },
    setQuickThemeSwitch: (enabled) => {
      try {
        localStorage.setItem(QUICK_THEME_SWITCH_STORAGE_KEY, enabled ? '1' : '0')
        set({ quickThemeSwitch: enabled, quickThemeSwitchError: null })
      } catch {
        set({ quickThemeSwitchError: 'Failed to save the quick theme switch setting.' })
      }
    },
    setTerminalFontSize: (size) => {
      try {
        if (size === null) localStorage.removeItem(TERMINAL_FONT_SIZE_STORAGE_KEY)
        else localStorage.setItem(TERMINAL_FONT_SIZE_STORAGE_KEY, String(size))
        set({ terminalFontSize: size, terminalFontSizeError: null })
      } catch {
        set({ terminalFontSizeError: 'Failed to save the terminal font size.' })
      }
    },
    setTerminalFontFamilies: (families) => {
      try {
        localStorage.setItem(TERMINAL_FONT_FAMILIES_STORAGE_KEY, JSON.stringify(families))
        set({ terminalFontFamilies: families, terminalFontError: null })
      } catch {
        set({ terminalFontError: 'Failed to save the terminal fonts.' })
      }
    },
    setTerminalCtrlVPaste: (enabled) => {
      try {
        localStorage.setItem(TERMINAL_CTRL_V_PASTE_STORAGE_KEY, enabled ? '1' : '0')
        set({ terminalCtrlVPaste: enabled, terminalPasteError: null })
      } catch {
        // The switch still applies for this run; only the save failed.
        set({
          terminalCtrlVPaste: enabled,
          terminalPasteError: 'Failed to save the terminal paste setting.',
        })
      }
    },
    setTerminalCopyAllNormalBuffer: (enabled) => {
      try {
        localStorage.setItem(TERMINAL_COPY_ALL_NORMAL_BUFFER_STORAGE_KEY, enabled ? '1' : '0')
        set({ terminalCopyAllNormalBuffer: enabled, terminalCopyAllError: null })
      } catch {
        // The switch still applies for this run; only the save failed.
        set({
          terminalCopyAllNormalBuffer: enabled,
          terminalCopyAllError: 'Failed to save the terminal copy setting.',
        })
      }
    },
    setTerminalActionsVisible: (visible) => {
      try {
        localStorage.setItem(TERMINAL_ACTIONS_VISIBLE_STORAGE_KEY, visible ? '1' : '0')
        set({ terminalActionsVisible: visible, terminalActionsError: null })
      } catch {
        set({
          terminalActionsVisible: visible,
          terminalActionsError: 'Failed to save the terminal actions setting.',
        })
      }
    },
    setTerminalKeypadVisible: (visible) => {
      try {
        localStorage.setItem(TERMINAL_KEYPAD_VISIBLE_STORAGE_KEY, visible ? '1' : '0')
        set({ terminalKeypadVisible: visible, terminalKeypadError: null })
      } catch {
        set({
          terminalKeypadVisible: visible,
          terminalKeypadError: 'Failed to save the terminal keyboard buttons setting.',
        })
      }
    },
    setContextUsageVisible: (visible) => {
      try {
        localStorage.setItem(CONTEXT_USAGE_VISIBLE_STORAGE_KEY, visible ? '1' : '0')
        set({ contextUsageVisible: visible, contextUsageError: null })
      } catch {
        set({
          contextUsageVisible: visible,
          contextUsageError: 'Failed to save the session context usage setting.',
        })
      }
    },
    setHtmlPreviewMode: (mode) => {
      try {
        localStorage.setItem(HTML_PREVIEW_STORAGE_KEY, mode)
        set({ htmlPreviewMode: mode, htmlPreviewError: null })
      } catch {
        set({ htmlPreviewMode: mode, htmlPreviewError: 'Failed to save the HTML preview setting.' })
      }
    },
    setSessionGroups: (groups) => {
      try {
        localStorage.setItem(SESSION_GROUPS_STORAGE_KEY, groups)
        set({ sessionGroups: groups, sessionGroupsError: null })
      } catch {
        set({
          sessionGroups: groups,
          sessionGroupsError: 'Failed to save the session groups setting.',
        })
      }
    },
    toggleMascot: () =>
      set((state) => {
        const visible = !state.mascotVisible
        try {
          localStorage.setItem(MASCOT_VISIBLE_STORAGE_KEY, visible ? '1' : '0')
          return { mascotVisible: visible, mascotError: null }
        } catch {
          return { mascotVisible: visible, mascotError: 'Failed to save the mascot setting.' }
        }
      }),

    setAutoSendHandoff: (next) => {
      set({ autoSendHandoff: next })
      save(APP_STATE_KEY.autoSendHandoffResume, next, 'Failed to save the setting.')
    },
    setHandoffInstruction: (next) =>
      applyInstruction(
        APP_STATE_KEY.handoffInstruction,
        next,
        get().handoffInstruction,
        (value, error) => set({ handoffInstruction: value, handoffInstructionError: error }),
        'Failed to save the Handoff instruction.',
      ),
    resetHandoffInstruction: () => {
      const previous = get().handoffInstruction
      set({ handoffInstruction: DEFAULT_HANDOFF_INSTRUCTION, handoffInstructionError: null })
      saveInstructionText(
        APP_STATE_KEY.handoffInstruction,
        '',
        previous,
        (value, error) => set({ handoffInstruction: value, handoffInstructionError: error }),
        'Failed to save the Handoff instruction.',
      )
    },
    setContinueInstruction: (next) =>
      applyInstruction(
        APP_STATE_KEY.continueInstruction,
        next,
        get().continueInstruction,
        (value, error) => set({ continueInstruction: value, continueInstructionError: error }),
        'Failed to save the Continue instruction.',
      ),
    resetContinueInstruction: () => {
      const previous = get().continueInstruction
      set({ continueInstruction: DEFAULT_CONTINUE_INSTRUCTION, continueInstructionError: null })
      saveInstructionText(
        APP_STATE_KEY.continueInstruction,
        '',
        previous,
        (value, error) => set({ continueInstruction: value, continueInstructionError: error }),
        'Failed to save the Continue instruction.',
      )
    },
    setStartInstruction: (next) =>
      applyInstruction(
        APP_STATE_KEY.startInstruction,
        next,
        get().startInstruction,
        (value, error) => set({ startInstruction: value, startInstructionError: error }),
        'Failed to save the Start instruction.',
        'start',
      ),
    resetStartInstruction: () => {
      const previous = get().startInstruction
      set({ startInstruction: DEFAULT_START_INSTRUCTION, startInstructionError: null })
      saveInstructionText(
        APP_STATE_KEY.startInstruction,
        '',
        previous,
        (value, error) => set({ startInstruction: value, startInstructionError: error }),
        'Failed to save the Start instruction.',
      )
    },
    setResumeInstruction: (next) =>
      applyInstruction(
        APP_STATE_KEY.resumeInstruction,
        next,
        get().resumeInstruction,
        (value, error) => set({ resumeInstruction: value, resumeInstructionError: error }),
        'Failed to save the Resume instruction.',
        'resume',
      ),
    resetResumeInstruction: () => {
      const previous = get().resumeInstruction
      set({ resumeInstruction: DEFAULT_RESUME_INSTRUCTION, resumeInstructionError: null })
      saveInstructionText(
        APP_STATE_KEY.resumeInstruction,
        '',
        previous,
        (value, error) => set({ resumeInstruction: value, resumeInstructionError: error }),
        'Failed to save the Resume instruction.',
      )
    },
    dismissResumeMigrationNotice: () => {
      const previous = get().resumeMigrationNotice
      set({ resumeMigrationNotice: null })
      void app.state.set(APP_STATE_KEY.resumeMigration, '').catch((error: unknown) => {
        set({ resumeMigrationNotice: previous })
        reportError(errorMessage(error, 'Failed to dismiss the previous Resume prompts.'))
      })
    },
    setChatSwitchEnabled: (next) => {
      set({ chatSwitchEnabled: next })
      save(APP_STATE_KEY.chatSwitchEnabled, next, 'Failed to save the setting.')
    },
    setAttentionSetting: (key, next) => {
      set((state) => ({ attentionSettings: { ...state.attentionSettings, [key]: next } }))
      save(ATTENTION_SETTING_KEYS[key], next, 'Failed to save the setting.')
    },
    setSshTileTemplate: (next) => {
      const checked = validateSshTileTemplate(next)
      if (!checked.ok) return checked.message
      const previous = get().sshTileTemplate
      const accept = (value: string, error: string | null): void =>
        set({ sshTileTemplate: value, sshTileTemplateError: error })
      accept(checked.value, null)
      saveInstructionText(
        APP_STATE_KEY.sshSessionTileTemplate,
        checked.value,
        previous,
        accept,
        'Failed to save the SSH tile format.',
      )
      return null
    },
    resetSshTileTemplate: () => {
      const previous = get().sshTileTemplate
      const accept = (value: string, error: string | null): void =>
        set({ sshTileTemplate: value, sshTileTemplateError: error })
      accept(DEFAULT_SSH_TILE_TEMPLATE, null)
      saveInstructionText(
        APP_STATE_KEY.sshSessionTileTemplate,
        '',
        previous,
        accept,
        'Failed to save the SSH tile format.',
      )
    },
    setActionBarLayout: (next) => {
      const checked = validateActionBarLayout(next)
      if (!checked.ok) return checked.message
      const previous = get().actionBarLayout
      const accept = (value: string, error: string | null): void =>
        set({ actionBarLayout: value, actionBarLayoutError: error })
      accept(checked.value, null)
      saveInstructionText(
        APP_STATE_KEY.actionBarLayout,
        checked.value,
        previous,
        accept,
        'Failed to save the action bar layout.',
      )
      return null
    },
    resetActionBarLayout: () => {
      const previous = get().actionBarLayout
      const accept = (value: string, error: string | null): void =>
        set({ actionBarLayout: value, actionBarLayoutError: error })
      accept(DEFAULT_ACTION_BAR_LAYOUT, null)
      saveInstructionText(
        APP_STATE_KEY.actionBarLayout,
        '',
        previous,
        accept,
        'Failed to save the action bar layout.',
      )
    },

    saveMainBranches: async (projectId, text) => {
      const message = mainBranchesError(text)
      if (message !== null) return { ok: false, invalid: true, message }
      const list = parseMainBranches(text).join(', ')
      const key = mainBranchesKey(projectId)
      try {
        await app.state.set(key, list)
      } catch (error) {
        return {
          ok: false,
          invalid: false,
          message: errorMessage(error, 'Failed to save the main branches.'),
        }
      }
      savedMainBranches.add(key)
      set(mainBranchesUpdate(get(), projectId, list, null))
      return { ok: true }
    },
    loadProjectMainBranches: (projectIds) => {
      for (const projectId of projectIds) {
        if (requestedProjects.has(projectId)) continue
        requestedProjects.add(projectId)
        void loadMainBranches(projectId, (list, error) =>
          set(mainBranchesUpdate(get(), projectId, list, error)),
        )
      }
    },

    hydrate: () => {
      let alive = true
      const loadFailed = (error: unknown): void => {
        if (alive) reportError(errorMessage(error, 'Failed to load settings.'))
      }
      void app.state
        .get(APP_STATE_KEY.autoSendHandoffResume)
        .then((value) => {
          if (alive) set({ autoSendHandoff: value === '1' })
        })
        .catch(loadFailed)
      void app.state
        .get(APP_STATE_KEY.handoffInstruction)
        .then((value) => {
          if (!alive) return
          set({
            handoffInstruction: resolveInstruction(value, DEFAULT_HANDOFF_INSTRUCTION),
            handoffInstructionError: invalidInstruction('Handoff', value),
          })
        })
        .catch(loadFailed)
      void app.state
        .get(APP_STATE_KEY.continueInstruction)
        .then((value) => {
          if (!alive) return
          set({
            continueInstruction: resolveInstruction(value, DEFAULT_CONTINUE_INSTRUCTION),
            continueInstructionError: invalidInstruction('Continue', value),
          })
        })
        .catch(loadFailed)
      void app.state
        .get(APP_STATE_KEY.startInstruction)
        .then((value) => {
          if (!alive) return
          set({
            startInstruction: resolveInstruction(value, DEFAULT_START_INSTRUCTION, 'start'),
            startInstructionError: invalidInstruction('Start', value, 'start'),
          })
        })
        .catch(loadFailed)
      void app.state
        .get(APP_STATE_KEY.resumeInstruction)
        .then((value) => {
          if (!alive) return
          set({
            resumeInstruction: resolveInstruction(value, DEFAULT_RESUME_INSTRUCTION, 'resume'),
            resumeInstructionError: invalidInstruction('Resume', value, 'resume'),
          })
        })
        .catch(loadFailed)
      void app.state
        .get(APP_STATE_KEY.resumeMigration)
        .then((value) => {
          if (alive) set({ resumeMigrationNotice: parseResumeMigrationNotice(value) })
        })
        .catch(loadFailed)
      // Missing or '1' means enabled (NEKODE-2).
      void app.state
        .get(APP_STATE_KEY.chatSwitchEnabled)
        .then((value) => {
          if (alive) set({ chatSwitchEnabled: value !== '0' })
        })
        .catch(loadFailed)
      void app.state
        .get(APP_STATE_KEY.sshSessionTileTemplate)
        .then((value) => {
          if (!alive) return
          set({
            sshTileTemplate: resolveSshTileTemplate(value),
            sshTileTemplateError: invalidStoredSshTileTemplate(value),
          })
        })
        .catch(loadFailed)
      void app.state
        .get(APP_STATE_KEY.actionBarLayout)
        .then((value) => {
          if (!alive) return
          set({
            actionBarLayout: resolveActionBarLayout(value),
            actionBarLayoutError: invalidStoredActionBarLayout(value),
          })
        })
        .catch(loadFailed)
      void loadMainBranches(null, (list, error) => {
        if (alive) set(mainBranchesUpdate(get(), null, list, error))
      })
      // The four attention off-switches ('0' = off, missing or anything else
      // = on). A failed read keeps the defaults (all on).
      const keys = ATTENTION_SETTING_KEYS
      void Promise.all([
        app.state.get(keys.badge),
        app.state.get(keys.chime),
        app.state.get(keys.activeChime),
        app.state.get(keys.activeIndicator),
      ])
        .then(([badge, chime, activeChime, activeIndicator]) => {
          if (alive)
            set({
              attentionSettings: parseAttentionSettings({
                badge,
                chime,
                activeChime,
                activeIndicator,
              }),
            })
        })
        .catch(loadFailed)
      return () => {
        alive = false
      }
    },
  }))
}

export type SettingsStoreApi = ReturnType<typeof createSettingsStore>
export const SettingsStoreContext = createContext<SettingsStoreApi | null>(null)

export function useSettingsStoreApi(): SettingsStoreApi {
  const store = useContext(SettingsStoreContext)
  if (store === null) throw new Error('useSettingsStore requires AppStoresProvider.')
  return store
}

export function useSettingsStore<T>(selector: (state: SettingsStore) => T): T {
  return useStore(useSettingsStoreApi(), selector)
}
