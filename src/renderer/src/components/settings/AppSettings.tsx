import type { AppApi } from '@shared/ipc-contract'
import type React from 'react'
import { useEffect, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { cn } from '../../lib/cn'
import { Icon, type LucideIcon } from '../../lib/icons'
import { defaultTerminalFontSize } from '../../lib/terminal-font'
import { TEST_ID } from '../../lib/test-ids'
import { isThemeId, THEME_IDS, THEMES } from '../../lib/theme'
import { settingsError, useSettingsStore } from '../../stores/useSettingsStore'
import { PluginsSettings } from '../plugins/PluginsSettings'
import { UsageSettings } from '../usage/UsageSettings'
import { ActionBarLayoutSettings } from './ActionBarLayoutSettings'
import { AiDictationSettings } from './AiDictationSettings'
import { AppUpdateBlock } from './AppUpdateBlock'
import { DictationDictionary } from './DictationDictionary'
import { DictationSettings } from './DictationSettings'
import { FontsSettings } from './FontsSettings'
import { GitBranchesSettings } from './GitBranchesSettings'
import { GlobalAgentProfilesSettings } from './GlobalAgentProfilesSettings'
import { InstructionSettings } from './InstructionSettings'
import { ResumeTemplatesSettings } from './ResumeTemplatesSettings'
import { SessionTileSettings } from './SessionTileSettings'
import { SettingsIcon } from './SettingsIcon'
import { SettingsShell } from './SettingsShell'
import {
  FieldRow,
  GroupBox,
  PageIntro,
  SectionLabel,
  SettingsGroup,
  SettingsSelect,
  SettingsSwitch,
  ShortcutKeys,
} from './settings-ui'

interface AppSettingsProps {
  usageEnabled?: boolean
  onUsageSaved?: (enabled?: boolean) => void
  app: AppApi
  initialTab?: SettingsTab
  dictationApi: AppApi['dictation']
  desktopDictation: ReturnType<typeof import('../../hooks/useDesktopDictation').useDesktopDictation>
  onClose: () => void
}

type SettingsTab =
  | 'general'
  | 'fonts'
  | 'shortcuts'
  | 'dictation'
  | 'agents'
  | 'usage'
  | 'plugins'
  | 'instructions'
  | 'resume'
  | 'update'
const SETTINGS_TABS: Array<{ id: SettingsTab; label: string; icon: LucideIcon }> = [
  { id: 'general', label: 'General', icon: Icon.sliders },
  { id: 'fonts', label: 'Fonts', icon: Icon.type },
  { id: 'shortcuts', label: 'Shortcuts', icon: Icon.keyboard },
  { id: 'dictation', label: 'Dictation', icon: Icon.dictation },
  { id: 'agents', label: 'AI profiles', icon: Icon.agent },
  { id: 'instructions', label: 'Instructions', icon: Icon.book },
  { id: 'resume', label: 'Work record sources', icon: Icon.sliders },
  { id: 'usage', label: 'Usage', icon: Icon.gauge },
  { id: 'plugins', label: 'Plugins', icon: Icon.plugin },
  { id: 'update', label: 'Update', icon: Icon.update },
]
function tabId(tab: SettingsTab): string {
  return tab === 'agents' ? 'app-settings-tab-agents' : `settings-tab-${tab}`
}
function panelId(tab: SettingsTab): string {
  return tab === 'agents' ? 'app-settings-panel-agents' : `settings-panel-${tab}`
}

// One row per app shortcut. Keys render as chips; keep each description in
// sync with the behavior actually implemented (App-level chords, terminal
// chords). This list is the product's shortcut documentation.
const SHORTCUT_SECTIONS: Array<{ heading: string; rows: Array<[string, string]> }> = [
  {
    heading: 'Global',
    rows: [
      ['Ctrl+N', 'Start a new session in the active project'],
      ['Ctrl+Tab', 'Switch to the next chat (across projects, skips hidden sessions)'],
      ['Ctrl+Shift+Tab', 'Switch to the previous chat (across projects, skips hidden sessions)'],
      ['Ctrl+`', 'Show or hide the bottom terminal panel'],
      ['Ctrl+B', 'Show or hide the left panel'],
      ['Ctrl+Alt+B', 'Show or hide the right panel'],
      ['Escape', 'Close dialogs and menus'],
    ],
  },
  {
    heading: 'Projects and Sessions lists',
    rows: [
      ['Up / Down', 'Move between rows'],
      ['Home / End', 'Go to the first or last row'],
      ['Delete', 'Close the selected session, after a question'],
      [
        'Right',
        'In Projects: expand the row, then go to its New session and File tree buttons. In Sessions: expand Hidden',
      ],
      [
        'Left',
        'In Projects: go back, collapse the row, then go one level up. In Sessions: collapse Hidden',
      ],
    ],
  },
  {
    heading: 'File tree',
    rows: [
      ['Up / Down', 'Move between rows'],
      ['Home / End', 'Go to the first or last row'],
      ['Right', 'Expand the folder, then go to its first entry'],
      ['Left', 'Collapse the folder, or go to the parent folder'],
      ['Shift+F10', 'Open the menu of the row'],
    ],
  },
  {
    heading: 'Terminal',
    rows: [
      ['Ctrl+C', 'Copy the selection, or abort the input line'],
      ['Ctrl+Shift+C', 'Copy the selection'],
      ['Ctrl+V / Ctrl+Shift+V', 'Paste text (Ctrl+V in full-screen programs is configurable)'],
      ['Ctrl+D', 'Close the chat at an empty prompt, otherwise delete a character'],
      ['Ctrl+U', 'Clear the input line'],
    ],
  },
]

export function AppSettings({
  usageEnabled = false,
  onUsageSaved,
  app,
  initialTab = 'general',
  dictationApi,
  desktopDictation,
  onClose,
}: AppSettingsProps): React.JSX.Element {
  // Domain state comes from the settings store, which persists each change.
  const {
    theme,
    quickThemeSwitch,
    onQuickThemeSwitchChange,
    chatSwitch,
    error,
    onThemeChange,
    onChatSwitchChange,
    attentionSettings,
    onAttentionSettingChange,
    terminalFontFamilies,
    onTerminalFontFamiliesChange,
    terminalFontSize,
    onTerminalFontSizeChange,
    terminalCtrlVPaste,
    onTerminalCtrlVPasteChange,
    terminalCopyAllNormalBuffer,
    onTerminalCopyAllNormalBufferChange,
    terminalActionsVisible,
    onTerminalActionsVisibleChange,
    terminalKeypadVisible,
    onTerminalKeypadVisibleChange,
    contextUsageVisible,
    onContextUsageVisibleChange,
    htmlPreviewMode,
    onHtmlPreviewModeChange,
    sessionGroups,
    onSessionGroupsChange,
    autoSendHandoff,
    setAutoSendHandoff,
    handoffInstruction,
    continueInstruction,
    handoffInstructionError,
    continueInstructionError,
    onSaveHandoffInstruction,
    onResetHandoffInstruction,
    onSaveContinueInstruction,
    onResetContinueInstruction,
    startInstruction,
    resumeInstruction,
    startInstructionError,
    resumeInstructionError,
    resumeMigrationNotice,
    onSaveStartInstruction,
    onResetStartInstruction,
    onSaveResumeInstruction,
    onResetResumeInstruction,
    onDismissResumeMigration,
    sshTileTemplate,
    sshTileTemplateError,
    onSaveSshTileTemplate,
    onResetSshTileTemplate,
    actionBarLayout,
    actionBarLayoutError,
    onSaveActionBarLayout,
    onResetActionBarLayout,
  } = useSettingsStore(
    useShallow((state) => ({
      theme: state.theme,
      quickThemeSwitch: state.quickThemeSwitch,
      onQuickThemeSwitchChange: state.setQuickThemeSwitch,
      chatSwitch: state.chatSwitchEnabled,
      error: settingsError(state),
      onThemeChange: state.setTheme,
      onChatSwitchChange: state.setChatSwitchEnabled,
      attentionSettings: state.attentionSettings,
      onAttentionSettingChange: state.setAttentionSetting,
      terminalFontFamilies: state.terminalFontFamilies,
      onTerminalFontFamiliesChange: state.setTerminalFontFamilies,
      terminalFontSize: state.terminalFontSize,
      onTerminalFontSizeChange: state.setTerminalFontSize,
      terminalCtrlVPaste: state.terminalCtrlVPaste,
      onTerminalCtrlVPasteChange: state.setTerminalCtrlVPaste,
      terminalCopyAllNormalBuffer: state.terminalCopyAllNormalBuffer,
      onTerminalCopyAllNormalBufferChange: state.setTerminalCopyAllNormalBuffer,
      terminalActionsVisible: state.terminalActionsVisible,
      onTerminalActionsVisibleChange: state.setTerminalActionsVisible,
      terminalKeypadVisible: state.terminalKeypadVisible,
      onTerminalKeypadVisibleChange: state.setTerminalKeypadVisible,
      contextUsageVisible: state.contextUsageVisible,
      onContextUsageVisibleChange: state.setContextUsageVisible,
      htmlPreviewMode: state.htmlPreviewMode,
      onHtmlPreviewModeChange: state.setHtmlPreviewMode,
      sessionGroups: state.sessionGroups,
      onSessionGroupsChange: state.setSessionGroups,
      autoSendHandoff: state.autoSendHandoff,
      setAutoSendHandoff: state.setAutoSendHandoff,
      handoffInstruction: state.handoffInstruction,
      continueInstruction: state.continueInstruction,
      handoffInstructionError: state.handoffInstructionError,
      continueInstructionError: state.continueInstructionError,
      onSaveHandoffInstruction: state.setHandoffInstruction,
      onResetHandoffInstruction: state.resetHandoffInstruction,
      onSaveContinueInstruction: state.setContinueInstruction,
      onResetContinueInstruction: state.resetContinueInstruction,
      startInstruction: state.startInstruction,
      resumeInstruction: state.resumeInstruction,
      startInstructionError: state.startInstructionError,
      resumeInstructionError: state.resumeInstructionError,
      resumeMigrationNotice: state.resumeMigrationNotice,
      onSaveStartInstruction: state.setStartInstruction,
      onResetStartInstruction: state.resetStartInstruction,
      onSaveResumeInstruction: state.setResumeInstruction,
      onResetResumeInstruction: state.resetResumeInstruction,
      onDismissResumeMigration: state.dismissResumeMigrationNotice,
      sshTileTemplate: state.sshTileTemplate,
      sshTileTemplateError: state.sshTileTemplateError,
      onSaveSshTileTemplate: state.setSshTileTemplate,
      onResetSshTileTemplate: state.resetSshTileTemplate,
      actionBarLayout: state.actionBarLayout,
      actionBarLayoutError: state.actionBarLayoutError,
      onSaveActionBarLayout: state.setActionBarLayout,
      onResetActionBarLayout: state.resetActionBarLayout,
    })),
  )
  const [selectedTab, setActiveTab] = useState<SettingsTab>(initialTab)
  const activeTab = selectedTab === 'usage' && !usageEnabled ? 'plugins' : selectedTab
  useEffect(() => {
    if (!usageEnabled && selectedTab === 'usage') setActiveTab('plugins')
  }, [selectedTab, usageEnabled])
  const selectRef = useRef<HTMLSelectElement>(null)
  const dialogRef = useRef<HTMLElement>(null)
  const pageLabel = SETTINGS_TABS.find((tab) => tab.id === activeTab)?.label ?? 'General'

  useEffect(() => {
    const previousFocus = document.activeElement
    if (selectRef.current !== null) selectRef.current.focus()
    else
      dialogRef.current
        ?.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')
        ?.focus()
    return () => {
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) {
        previousFocus.focus()
      }
    }
  }, [])

  const quickThemeControl = (
    <SettingsSwitch
      id="app-quick-theme-switch"
      label="Quick theme switcher in the status bar"
      checked={quickThemeSwitch}
      divided
      testId={TEST_ID.settingsQuickThemeSwitch}
      onChange={onQuickThemeSwitchChange}
    />
  )

  return (
    <SettingsShell
      midnight={theme === 'nekode-midnight'}
      labelledBy="app-settings-title"
      screenReaderTitle="App Settings"
      leading={
        <SettingsIcon icon={Icon.settings} size={16} className="shrink-0 text-ink-secondary" />
      }
      title={theme === 'nekode-midnight' ? 'App Settings' : 'Settings'}
      pageLabel={pageLabel}
      closeLabel="Close app settings"
      items={SETTINGS_TABS.filter((tab) => usageEnabled || tab.id !== 'usage').map((tab) => ({
        id: tab.id,
        label: tab.label,
        icon: tab.icon,
        tabDomId: tabId(tab.id),
        panelDomId: panelId(tab.id),
        testId:
          tab.id === 'general'
            ? TEST_ID.settingsGeneralTab
            : tab.id === 'shortcuts'
              ? TEST_ID.settingsShortcutsTab
              : tab.id === 'instructions'
                ? TEST_ID.settingsInstructionsTab
                : tab.id === 'update'
                  ? TEST_ID.settingsUpdateTab
                  : undefined,
      }))}
      activeId={activeTab}
      onSelect={(id) => setActiveTab(id as SettingsTab)}
      onClose={onClose}
      keyboard="dialog"
      dialogRef={dialogRef}
      error={error ?? (activeTab === 'dictation' ? null : desktopDictation.control.error)}
    >
      {activeTab === 'general' ? (
        <div className="flex max-w-[660px] flex-col gap-7">
          <PageIntro title="General" description="Look and behaviour of the whole app." />
          <SettingsGroup label="Appearance">
            <SectionLabel title="Appearance" />
            <GroupBox>
              <FieldRow label="Theme" htmlFor="app-theme" description="Colours for the whole app.">
                <SettingsSelect
                  id="app-theme"
                  value={theme}
                  selectRef={selectRef}
                  onChange={(value) => {
                    if (isThemeId(value)) onThemeChange(value)
                  }}
                >
                  {THEME_IDS.map((id) => (
                    <option key={id} value={id}>
                      {THEMES[id].label}
                    </option>
                  ))}
                </SettingsSelect>
              </FieldRow>
              {theme !== 'nekode-midnight' && quickThemeControl}
              <FieldRow
                label="Session groups"
                htmlFor="app-session-groups"
                description="How the Sessions view joins sessions of one project."
                divided
              >
                <SettingsSelect
                  id="app-session-groups"
                  value={sessionGroups}
                  testId={TEST_ID.settingsSessionGroups}
                  onChange={(value) => onSessionGroupsChange(value === 'box' ? 'box' : 'line')}
                >
                  <option value="line">Line</option>
                  <option value="box">Box</option>
                </SettingsSelect>
              </FieldRow>
              {theme === 'nekode-midnight' && quickThemeControl}
              <SettingsSwitch
                id="app-context-usage-visible"
                label="Session context usage (beta)"
                description="Show token counts on session tiles. Counts may be inaccurate."
                checked={contextUsageVisible}
                divided
                onChange={onContextUsageVisibleChange}
              />
            </GroupBox>
          </SettingsGroup>
          <SettingsGroup label="Files">
            <SectionLabel title="Files" />
            <GroupBox>
              <FieldRow label="Open HTML previews in" htmlFor="app-html-preview">
                <SettingsSelect
                  id="app-html-preview"
                  value={htmlPreviewMode}
                  onChange={(value) =>
                    onHtmlPreviewModeChange(value === 'window' ? 'window' : 'browser')
                  }
                >
                  <option value="browser">Default browser</option>
                  <option value="window">Separate NeKode window</option>
                </SettingsSelect>
              </FieldRow>
            </GroupBox>
          </SettingsGroup>
          <GitBranchesSettings projectId={null} />
          <SettingsGroup label="Terminal">
            <SectionLabel title="Terminal" />
            <GroupBox>
              <SettingsSwitch
                id="app-terminal-actions-visible"
                label="Show Dictation and Send buttons"
                description="Show the action row below chat consoles."
                checked={terminalActionsVisible}
                onChange={onTerminalActionsVisibleChange}
              />
              <SettingsSwitch
                id="app-terminal-keypad-visible"
                label="Show keyboard buttons"
                description="Show arrow and Backspace buttons below chat consoles."
                checked={terminalKeypadVisible}
                divided
                testId={TEST_ID.settingsTerminalKeypadVisible}
                onChange={onTerminalKeypadVisibleChange}
              />
              <SettingsSwitch
                id="app-terminal-copy-all-normal-buffer"
                label="Copy all output from shell history"
                description="When on, Copy all output copies the shell history even while a full-screen program is open. When off, it copies what the terminal shows."
                checked={terminalCopyAllNormalBuffer}
                divided
                testId={TEST_ID.settingsTerminalCopyAllNormalBuffer}
                onChange={onTerminalCopyAllNormalBufferChange}
              />
            </GroupBox>
          </SettingsGroup>
          <SettingsGroup label="Keyboard">
            <SectionLabel title="Keyboard" />
            <GroupBox>
              <SettingsSwitch
                id="app-chat-switch"
                label="Switch chats with Ctrl+Tab"
                description={theme === 'nekode-midnight' ? 'Skips hidden ones.' : undefined}
                checked={chatSwitch}
                testId={TEST_ID.settingsChatSwitch}
                onChange={onChatSwitchChange}
              />
              <SettingsSwitch
                id="app-terminal-ctrl-v-paste"
                label="Paste with Ctrl+V in terminals"
                description="When off, full-screen programs handle Ctrl+V. Ctrl+Shift+V always pastes text."
                checked={terminalCtrlVPaste}
                divided
                onChange={onTerminalCtrlVPasteChange}
              />
            </GroupBox>
          </SettingsGroup>
          <SessionTileSettings
            value={sshTileTemplate}
            storedError={sshTileTemplateError}
            onSave={onSaveSshTileTemplate}
            onReset={onResetSshTileTemplate}
          />
          <ActionBarLayoutSettings
            value={actionBarLayout}
            storedError={actionBarLayoutError}
            onSave={onSaveActionBarLayout}
            onReset={onResetActionBarLayout}
          />
          <SettingsGroup label="Attention">
            <SectionLabel title="Attention" />
            <GroupBox>
              <SettingsSwitch
                id="app-attention-badge"
                label="Attention badges on chat rows"
                checked={attentionSettings.badge}
                testId={TEST_ID.settingsAttentionBadge}
                onChange={(next) => onAttentionSettingChange('badge', next)}
              />
              <SettingsSwitch
                id="app-attention-active-indicator"
                label="Attention indicator on the active chat's row"
                checked={attentionSettings.activeIndicator}
                divided
                testId={TEST_ID.settingsAttentionActiveIndicator}
                onChange={(next) => onAttentionSettingChange('activeIndicator', next)}
              />
              <SettingsSwitch
                id="app-attention-chime"
                label="Chime when a background chat needs attention"
                checked={attentionSettings.chime}
                divided
                testId={TEST_ID.settingsAttentionChime}
                onChange={(next) => onAttentionSettingChange('chime', next)}
              />
              <SettingsSwitch
                id="app-attention-active-chime"
                label="Chime when the active chat needs attention"
                checked={attentionSettings.activeChime}
                divided
                testId={TEST_ID.settingsAttentionActiveChime}
                onChange={(next) => onAttentionSettingChange('activeChime', next)}
              />
            </GroupBox>
          </SettingsGroup>
        </div>
      ) : activeTab === 'instructions' ? (
        <InstructionSettings
          app={app}
          handoffInstruction={handoffInstruction}
          continueInstruction={continueInstruction}
          handoffInstructionError={handoffInstructionError}
          continueInstructionError={continueInstructionError}
          startInstruction={startInstruction}
          resumeInstruction={resumeInstruction}
          startInstructionError={startInstructionError}
          resumeInstructionError={resumeInstructionError}
          resumeMigrationNotice={resumeMigrationNotice}
          onSaveStart={onSaveStartInstruction}
          onResetStart={onResetStartInstruction}
          onSaveResume={onSaveResumeInstruction}
          onResetResume={onResetResumeInstruction}
          onDismissResumeMigration={onDismissResumeMigration}
          autoSend={autoSendHandoff}
          onAutoSendChange={setAutoSendHandoff}
          onSaveHandoff={onSaveHandoffInstruction}
          onResetHandoff={onResetHandoffInstruction}
          onSaveContinue={onSaveContinueInstruction}
          onResetContinue={onResetContinueInstruction}
          onManageTemplates={() => setActiveTab('resume')}
        />
      ) : activeTab === 'resume' ? (
        <ResumeTemplatesSettings app={app} resumeInstruction={resumeInstruction} />
      ) : activeTab === 'usage' ? (
        <UsageSettings
          app={app}
          onSaved={onUsageSaved}
          onOpenPlugins={() => setActiveTab('plugins')}
        />
      ) : activeTab === 'plugins' ? (
        <PluginsSettings
          api={app.plugins}
          ai={app}
          usage={{
            enabled: usageEnabled,
            configure: () => setActiveTab('usage'),
            save: async (next) => {
              const saved = await app.usage.setEnabled(next)
              onUsageSaved?.(saved)
            },
          }}
        />
      ) : activeTab === 'agents' ? (
        <GlobalAgentProfilesSettings app={app} />
      ) : activeTab === 'fonts' ? (
        <FontsSettings
          families={terminalFontFamilies}
          size={terminalFontSize}
          defaultSize={defaultTerminalFontSize(theme)}
          onFamiliesChange={onTerminalFontFamiliesChange}
          onSizeChange={onTerminalFontSizeChange}
        />
      ) : activeTab === 'dictation' ? (
        <div className="flex max-w-[660px] flex-col gap-7">
          <PageIntro
            title="Dictation"
            description="Speech-to-text for session input. Recordings go to the provider you choose below."
          />
          <DictationSettings api={dictationApi} desktopDictation={desktopDictation} />
          <AiDictationSettings app={app} />
          <DictationDictionary api={dictationApi} app={app} />
        </div>
      ) : activeTab === 'update' ? (
        <div className="flex max-w-[660px] flex-col gap-7">
          <PageIntro
            title="Update"
            description="Check for a newer NeKode release and install it from GitHub."
          />
          <AppUpdateBlock app={app} />
        </div>
      ) : (
        <div
          data-testid={TEST_ID.settingsShortcutsTable}
          className="flex max-w-[660px] flex-col gap-7"
        >
          <PageIntro
            title="Shortcuts"
            description="Built-in keyboard shortcuts. How Ctrl+V behaves in full-screen programs is set in General."
          />
          {SHORTCUT_SECTIONS.map((section) => (
            <SettingsGroup key={section.heading} label={section.heading}>
              <SectionLabel title={section.heading} />
              <GroupBox>
                {section.rows.map(([keys, description], index) => (
                  <div
                    key={keys}
                    className={cn(
                      'nk-settings-shortcut grid min-h-11 grid-cols-[minmax(0,1fr)_auto] items-center gap-6 px-4 py-2',
                      index > 0 && 'border-t border-edge',
                    )}
                  >
                    <span className="text-[13px] text-ink">
                      {theme === 'nekode-midnight' && keys === 'Ctrl+Tab'
                        ? 'Switch to the next chat, in the order of the Sessions list without Hidden'
                        : theme === 'nekode-midnight' && keys === 'Ctrl+Shift+Tab'
                          ? 'Switch to the previous chat, in the order of the Sessions list without Hidden'
                          : description}
                    </span>
                    <ShortcutKeys chord={keys} />
                  </div>
                ))}
              </GroupBox>
            </SettingsGroup>
          ))}
        </div>
      )}
    </SettingsShell>
  )
}
