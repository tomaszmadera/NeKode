// Stable test ids shared by the shell, navigation and chat workspace.
// Kept out of App.tsx so components never import from App (no import cycle).

export const TEST_ID = {
  appShell: 'app-shell',
  /** Window title bar strip (drag surface); absent in the floating theme. */
  titleBar: 'title-bar',
  previewTitleBar: 'preview-title-bar',
  previewNotice: 'preview-notice',
  leftNav: 'region-left',
  leftDrawerToggle: 'left-panel-drawer-toggle',
  leftDrawerOverlay: 'left-panel-drawer-overlay',
  tabStrip: 'tab-strip',
  /** Sideways scrolling part of the tab strip: every tab, without Project Settings. */
  tabScroller: 'tab-scroller',
  tabTerminal: 'tab-terminal',
  /** Non-closable project home tab, first in the strip (spec project-home Behaviour 1). */
  kanbanTab: 'tab-kanban',
  /** Home tab setup welcome of a project with no task source (spec project-home Behaviour 3). */
  projectHomeWelcome: 'project-home-welcome',
  projectHomeConnectTracker: 'project-home-connect-tracker',
  /** `Use a local task list` on the welcome (spec project-home Behaviour 7). */
  projectHomeUseLocal: 'project-home-use-local',
  projectHomeUseLocalError: 'project-home-use-local-error',
  /** Home tab while the binding read is still loading (spec project-home Edge cases). */
  projectHomeLoading: 'project-home-loading',
  /** Home tab when the binding read failed (spec project-home Errors). */
  projectHomeError: 'project-home-error',
  /** Project Settings gear button in the tab strip. */
  tabProjectSettings: 'tab-project-settings',
  /** Context menu of a file tab (right click / ContextMenu key / Shift+F10). */
  tabContextMenu: 'tab-context-menu',
  tabContextMenuOverlay: 'tab-context-menu-overlay',
  tabContextCopyRelative: 'tab-context-copy-relative',
  tabContextCopyAbsolute: 'tab-context-copy-absolute',
  actionRowSlot: 'action-row-slot',
  /** `More actions` trigger of a narrow action row, and its menu. */
  actionMore: 'action-more',
  actionMoreMenu: 'action-more-menu',
  /** Button at the start of the action bar to create a new session. */
  actionNewChat: 'action-new-chat',
  /** Context menu of a custom action button (right click / ContextMenu key / Shift+F10). */
  actionContextMenu: 'action-context-menu',
  actionContextCopyCommand: 'action-context-copy-command',
  statusBar: 'status-bar',
  statusProjectName: 'status-project-name',
  statusProjectPath: 'status-project-path',
  statusRuntimes: 'status-runtimes',
  statusRuntimeMore: 'status-runtime-more',
  statusGitBranch: 'status-git-branch',
  statusGitStatus: 'status-git-status',
  statusGitNone: 'status-git-none',
  /** Quick theme switcher in the status bar. */
  statusThemeSwitcher: 'status-theme-switcher',
  statusScreenshot: 'status-screenshot',
  statusIconRow: 'status-icon-row',
  /** Toggle button for the left panel in the status bar. */
  statusLeftToggle: 'status-left-toggle',
  /** Toggle button for the right panel in the status bar. */
  statusRightToggle: 'status-right-toggle',
  /** Toggle button for bottom terminal in the status bar. */
  statusTerminalToggle: 'status-terminal-toggle',
  /** Notification bell at the end of the status-bar icon row. */
  statusNotifications: 'status-notifications',
  centerSurface: 'region-center-surface',
  rightRegion: 'region-right',
  rightFilesEmpty: 'right-files-empty',
  bottomRegion: 'region-bottom',
  bottomNewTerminal: 'bottom-new-terminal',
  bottomEmpty: 'bottom-empty',
  bottomTerminalError: 'bottom-terminal-error',
  bottomTerminalRetry: 'bottom-terminal-retry',
  bottomTerminalSettings: 'bottom-terminal-settings',
  bottomTabList: 'bottom-tab-list',
  leftResizeHandle: 'resize-handle-left',
  rightResizeHandle: 'resize-handle-right',
  bottomResizeHandle: 'resize-handle-bottom',
  projectList: 'project-list',
  projectListArea: 'project-list-area',
  projectsHeader: 'projects-header',
  emptyProjectList: 'project-list-empty',
  addProjectButton: 'add-project-button',
  welcomeSurface: 'welcome-surface',
  actionNotice: 'action-notice',
  newChatButton: 'new-chat-button',
  /** Agent profile menu of the New Chat button (right click / ContextMenu key). */
  newChatAgentMenu: 'new-chat-agent-menu',
  /** Menu row while the project's agent profiles load. */
  newChatAgentMenuLoading: 'new-chat-agent-menu-loading',
  /** Menu row when the agent profiles could not be read. */
  newChatAgentMenuError: 'new-chat-agent-menu-error',
  /** Opens Project Settings on the AI profiles tab. */
  newChatAgentConfigure: 'new-chat-agent-configure',
  chatWorkspace: 'chat-workspace',
  chatSurfaceHost: 'chat-surface-host',
  terminalHost: 'terminal-host',
  terminalView: 'terminal-view',
  terminalSpawnError: 'terminal-spawn-error',
  terminalRetry: 'terminal-retry',
  startNewChatState: 'start-new-chat-state',
  startNewChatButton: 'start-new-chat-button',
  /** Welcome illustration surface: contextual add-project primary action. */
  welcomeAddProjectButton: 'welcome-add-project-button',
  /** Welcome surface: opens a project that was added but did not open. */
  welcomeOpenProjectButton: 'welcome-open-project-button',
  projectContextMenu: 'project-context-menu',
  /** Context menu of a session tile in the Sessions view. */
  sessionContextMenu: 'session-context-menu',
  /** Heading of the hidden sessions at the end of the Sessions view. */
  hiddenSessionsHeading: 'hidden-sessions-heading',
  filesBackButton: 'files-back-button',
  filesProjectName: 'files-project-name',
  /** Project path in the Files subheader (home shown as `~`). */
  filesProjectPath: 'files-project-path',
  /** Manual re-read of the open file tree (spec Behaviour 25). */
  filesRefreshButton: 'files-refresh-button',
  fileTree: 'file-tree',
  fileTreeError: 'file-tree-error',
  /** Git status letter badge of a file-tree entry (NEKODE-31). */
  fileTreeGitBadge: 'file-tree-git-badge',
  /** Context menu of a file or directory row (NEKODE-38). */
  fileTreeContextMenu: 'file-tree-context-menu',
  fileTreeShowInFolder: 'file-tree-show-in-folder',
  fileTreeOpenInWindow: 'file-tree-open-in-window',
  fileTreeCopyAbsolutePath: 'file-tree-copy-absolute-path',
  fileTreeCopyRelativePath: 'file-tree-copy-relative-path',
  fileTreeTrash: 'file-tree-trash',
  filePreviewError: 'file-preview-error',
  filePreviewTooLarge: 'file-preview-too-large',
  filePreviewBinary: 'file-preview-binary',
  filePreviewOpenExternal: 'file-preview-open-external',
  filePreviewRetry: 'file-preview-retry',
  filePreviewMonaco: 'file-preview-monaco',
  /** Action-row switch for a markdown file tab (user decision 2026-10-06). */
  fileMarkdownCode: 'file-markdown-code',
  fileMarkdownPreview: 'file-markdown-preview',
  /** Comparison with the last commit, and line wrapping, of a file tab. */
  fileViewChanges: 'file-view-changes',
  fileWrap: 'file-wrap',
  /** Rendered Markdown surface inside a file tab. */
  fileMarkdownRender: 'file-markdown-render',
  /** Rendered Mermaid diagram inside that surface (NEKODE-76). */
  fileMarkdownDiagram: 'file-markdown-diagram',
  fileMarkdownDiagramError: 'file-markdown-diagram-error',
  /** Always-visible control bar of a rendered diagram (user decision 2026-10-13). */
  fileMarkdownDiagramControls: 'file-markdown-diagram-controls',
  fileMarkdownDiagramZoomOut: 'file-markdown-diagram-zoom-out',
  fileMarkdownDiagramZoomLevel: 'file-markdown-diagram-zoom-level',
  fileMarkdownDiagramZoomIn: 'file-markdown-diagram-zoom-in',
  fileMarkdownDiagramFit: 'file-markdown-diagram-fit',
  fileMarkdownDiagramMode: 'file-markdown-diagram-mode',
  /** Right-click menu of the read-only file preview (Copy / Select All). */
  editorContextMenu: 'editor-context-menu',
  editorContextCopy: 'editor-context-copy',
  editorContextSelectAll: 'editor-context-select-all',
  /** Chat row attention badge (chat attention badge spec Behaviour 5). */
  chatAttentionBadge: 'chat-attention-badge',
  chatActivity: 'chat-activity',
  chatStatusDot: 'chat-status-dot',
  chatTaskProgress: 'chat-task-progress',
  taskProgressButton: 'task-progress-button',
  taskProgressPanel: 'task-progress-panel',
  chatTime: 'chat-time',
  /** Modal confirmation dialog for destructive actions (e.g. close chat). */
  confirmDialog: 'confirm-dialog',
  confirmDialogCancel: 'confirm-dialog-cancel',
  confirmDialogConfirm: 'confirm-dialog-confirm',
  terminalPromptSend: 'terminal-prompt-send',
  terminalPromptDictation: 'terminal-prompt-dictation',
  terminalPromptDictationLevel: 'terminal-prompt-dictation-level',
  terminalPromptKeypad: 'terminal-prompt-keypad',
  terminalPromptKeyLeft: 'terminal-prompt-key-left',
  terminalPromptKeyRight: 'terminal-prompt-key-right',
  terminalPromptKeyUp: 'terminal-prompt-key-up',
  terminalPromptKeyDown: 'terminal-prompt-key-down',
  terminalPromptKeyBackspace: 'terminal-prompt-key-backspace',
  handoffPicker: 'handoff-picker',
  handoffPickerLoading: 'handoff-picker-loading',
  handoffPickerUnconfigured: 'handoff-picker-unconfigured',
  handoffPickerConfigure: 'handoff-picker-configure',
  handoffPickerPlainPaste: 'handoff-picker-plain-paste',
  handoffPickerError: 'handoff-picker-error',
  handoffPickerEmpty: 'handoff-picker-empty',
  handoffPickerList: 'handoff-picker-list',
  handoffPickerEntry: 'handoff-picker-entry',
  handoffPickerBlocked: 'handoff-picker-blocked',
  /** Left-panel footer: the App Settings opener (bottom of the panel). */
  appSettingsButton: 'app-settings-button',
  panelMascot: 'panel-mascot',
  mascotToggle: 'mascot-toggle',
  /** Left-panel footer: opens a pre-filled GitHub issue (NEKODE-105). */
  reportIssueLink: 'report-issue-link',
  /** Left-panel footer: displays current application version and opens App Settings. */
  panelAppVersion: 'panel-app-version',
  /** App Settings Update tab: quiet update block. */
  appUpdate: 'app-update',
  /** App Settings Update tab: download and start the published Windows installer. */
  appUpdateButton: 'app-update-button',
  settingsAutoSend: 'settings-auto-send',
  /** App Settings: quick theme switcher in status bar toggle. */
  settingsQuickThemeSwitch: 'settings-quick-theme-switch',
  /** App Settings: Ctrl+Tab chat switching on/off (NEKODE-2). */
  settingsChatSwitch: 'settings-chat-switch',
  /** App Settings: attention alert toggles (attention-alert-settings spec). */
  settingsAttentionBadge: 'settings-attention-badge',
  settingsAttentionActiveIndicator: 'settings-attention-active-indicator',
  settingsAttentionChime: 'settings-attention-chime',
  settingsAttentionActiveChime: 'settings-attention-active-chime',
  /** App Settings: General tab button. */
  settingsGeneralTab: 'settings-general-tab',
  /** App Settings: Shortcuts tab button. */
  settingsShortcutsTab: 'settings-shortcuts-tab',
  /** App Settings: Update tab button (last tab). */
  settingsUpdateTab: 'settings-update-tab',
  /** App Settings: Instructions tab and its Handoff/Continue/Resume controls (NEKODE-172). */
  settingsInstructionsTab: 'settings-instructions-tab',
  instructionsAffectedProjects: 'instructions-affected-projects',
  instructionHandoffEditor: 'instruction-handoff-editor',
  instructionHandoffSave: 'instruction-handoff-save',
  instructionHandoffReset: 'instruction-handoff-reset',
  instructionHandoffPreview: 'instruction-handoff-preview',
  instructionHandoffError: 'instruction-handoff-error',
  instructionContinueEditor: 'instruction-continue-editor',
  instructionContinueSave: 'instruction-continue-save',
  instructionContinueReset: 'instruction-continue-reset',
  instructionContinuePreview: 'instruction-continue-preview',
  instructionContinueError: 'instruction-continue-error',
  /** Start and Resume instruction editors (NEKODE-187). */
  instructionStartEditor: 'instruction-start-editor',
  instructionStartSave: 'instruction-start-save',
  instructionStartReset: 'instruction-start-reset',
  instructionStartPreview: 'instruction-start-preview',
  instructionStartError: 'instruction-start-error',
  instructionStartKanbanNote: 'instruction-start-kanban-note',
  instructionResumeEditor: 'instruction-resume-editor',
  instructionResumeSave: 'instruction-resume-save',
  instructionResumeReset: 'instruction-resume-reset',
  instructionResumePreview: 'instruction-resume-preview',
  instructionResumeError: 'instruction-resume-error',
  instructionResumeImport: 'instruction-resume-import',
  instructionResumeMigration: 'instruction-resume-migration',
  instructionResumeMigrationDismiss: 'instruction-resume-migration-dismiss',
  instructionManageTemplates: 'instruction-manage-templates',
  instructionStopNote: 'instruction-stop-note',
  /** Resume template editor: projects that bind the selected template (NEKODE-172). */
  resumeTemplateUsage: 'resume-template-usage',
  /** App Settings: shortcut table on the Shortcuts tab. */
  settingsShortcutsTable: 'settings-shortcuts-table',
  /** Project Settings: Shell tab (spec project-shell-selection). */
  settingsShellTab: 'settings-shell-tab',
  /** Project Settings: Actions & Configuration tab. */
  settingsActionsTab: 'settings-actions-tab',
  /** Project Settings: Kanban tab button + panel (spec kanban-adapter-interface). */
  settingsKanbanTab: 'settings-kanban-tab',
  /** `Work record` tab in Project Settings (separation spec). */
  settingsWorkRecordTab: 'settings-work-record-tab',
  settingsKanbanPanel: 'settings-kanban-panel',
  settingsKanbanLoading: 'settings-kanban-loading',
  settingsKanbanSecretSessionOnly: 'settings-kanban-secret-session-only',
  settingsKanbanEmpty: 'settings-kanban-empty',
  settingsKanbanAdapterSelect: 'settings-kanban-adapter-select',
  settingsKanbanAdapterMissing: 'settings-kanban-adapter-missing',
  /** Hint under the source select while a disabled Kanban plugin is selected (NEKODE-210). */
  settingsKanbanPluginDisabled: 'settings-kanban-plugin-disabled',
  settingsKanbanPluginFailed: 'settings-kanban-plugin-failed',
  /** `Use a local task list` in the Tasks section while unbound (spec project-home Behaviour 7). */
  settingsKanbanUseLocal: 'settings-kanban-use-local',
  /** Relative task-file path shown for `local-file` (spec project-home Behaviour 10). */
  settingsKanbanLocalPath: 'settings-kanban-local-path',
  /** `Teach agents` while a source is bound, and its confirm dialog (spec project-home Behaviour 11). */
  settingsKanbanTeachAgents: 'settings-kanban-teach-agents',
  settingsKanbanTeachFile: 'settings-kanban-teach-file',
  settingsKanbanTeachReplace: 'settings-kanban-teach-replace',
  settingsKanbanTeachNew: 'settings-kanban-teach-new',
  settingsKanbanTeachOrigin: 'settings-kanban-teach-origin',
  settingsKanbanTeachText: 'settings-kanban-teach-text',
  settingsKanbanTeachDiff: 'settings-kanban-teach-diff',
  settingsKanbanTeachNoChanges: 'settings-kanban-teach-no-changes',
  settingsKanbanTeachCurrentHidden: 'settings-kanban-teach-current-hidden',
  settingsKanbanTeachBoundary: 'settings-kanban-teach-boundary',
  settingsKanbanTeachNotice: 'settings-kanban-teach-notice',
  settingsKanbanTeachProfiles: 'settings-kanban-teach-profiles',
  settingsKanbanTeachNoProfiles: 'settings-kanban-teach-no-profiles',
  settingsKanbanTeachError: 'settings-kanban-teach-error',
  settingsKanbanTeachDone: 'settings-kanban-teach-done',
  /** `Teach agents` in the Work record tab and its confirm dialog (separation spec). */
  settingsWorkRecordTeachAgents: 'settings-work-record-teach-agents',
  settingsWorkRecordTeachFile: 'settings-work-record-teach-file',
  settingsWorkRecordTeachReplace: 'settings-work-record-teach-replace',
  settingsWorkRecordTeachNew: 'settings-work-record-teach-new',
  settingsWorkRecordTeachOrigin: 'settings-work-record-teach-origin',
  settingsWorkRecordTeachText: 'settings-work-record-teach-text',
  settingsWorkRecordTeachDiff: 'settings-work-record-teach-diff',
  settingsWorkRecordTeachNoChanges: 'settings-work-record-teach-no-changes',
  settingsWorkRecordTeachCurrentHidden: 'settings-work-record-teach-current-hidden',
  settingsWorkRecordTeachBoundary: 'settings-work-record-teach-boundary',
  settingsWorkRecordTeachNotice: 'settings-work-record-teach-notice',
  settingsWorkRecordTeachProfiles: 'settings-work-record-teach-profiles',
  settingsWorkRecordTeachNoProfiles: 'settings-work-record-teach-no-profiles',
  settingsWorkRecordTeachError: 'settings-work-record-teach-error',
  settingsWorkRecordTeachDone: 'settings-work-record-teach-done',
  settingsKanbanSave: 'settings-kanban-save',
  settingsKanbanSaved: 'settings-kanban-saved',
  settingsKanbanTest: 'settings-kanban-test',
  /** Inline container carrying the test-in-progress/success/failure text. */
  settingsKanbanTestResult: 'settings-kanban-test-result',
  /**
   * Inline hint shown while Test connection is disabled because the displayed
   * adapter is not yet the persisted binding (spec Behaviour 8).
   */
  settingsKanbanTestHint: 'settings-kanban-test-hint',
  /** Project Settings: Task progress tab (spec task-progress-adapters Behaviour 7-10). */
  settingsTaskProgressTab: 'settings-task-progress-tab',
  settingsTaskProgressPanel: 'settings-task-progress-panel',
  settingsTaskProgressLoading: 'settings-task-progress-loading',
  settingsTaskProgressEmpty: 'settings-task-progress-empty',
  settingsTaskProgressWarnings: 'settings-task-progress-warnings',
  settingsTaskProgressAdapterSelect: 'settings-task-progress-adapter-select',
  settingsTaskProgressAdapterMissing: 'settings-task-progress-adapter-missing',
  settingsTaskProgressAdapterDisabled: 'settings-task-progress-adapter-disabled',
  settingsTaskProgressSave: 'settings-task-progress-save',
  settingsTaskProgressSaved: 'settings-task-progress-saved',
  settingsTaskProgressFormError: 'settings-task-progress-form-error',
  settingsTaskProgressTest: 'settings-task-progress-test',
  settingsTaskProgressTestResult: 'settings-task-progress-test-result',
  settingsTaskProgressCopy: 'settings-task-progress-copy',
  settingsTaskProgressCopyList: 'settings-task-progress-copy-list',
  settingsTaskProgressCopyNotice: 'settings-task-progress-copy-notice',
  settingsTaskProgressReadState: 'settings-task-progress-read-state',
  /** Project Settings: Agents tab (kanban task launch amendment). */
  settingsAgentsTab: 'settings-agents-tab',
  /** Project Settings `Plugins` tab (plugin-system spec rule 23). */
  settingsPluginsTab: 'settings-plugins-tab',
  /** Headless overrides under Project Settings > AI profiles (spec ai-profiles rules 14-15). */
  settingsAiPanel: 'settings-ai-panel',
  settingsAiProjectDefault: 'settings-ai-project-default',
  settingsAiEffective: 'settings-ai-effective',
  /** App Settings > AI profiles: `Default AI profile` (spec ai-profiles rule 13). */
  settingsAiAppDefault: 'settings-ai-app-default',
  /** A consumer's `AI profile` select on its feature settings page (rule 13). */
  settingsAiConsumerSelect: 'settings-ai-consumer-select',
  settingsAiDictationInstruction: 'settings-ai-dictation-instruction',
  settingsAiDictationSave: 'settings-ai-dictation-save',
  settingsAiDictationReset: 'settings-ai-dictation-reset',
  settingsAgentsPanel: 'settings-agents-panel',
  settingsAgentsEmpty: 'settings-agents-empty',
  settingsAgentsError: 'settings-agents-error',
  settingsAgentsDefault: 'settings-agents-default',
  /** Read-only Kanban board surface (spec kanban-adapter-interface Behaviour 14). */
  kanbanBoard: 'kanban-board',
  kanbanBoardLoading: 'kanban-board-loading',
  kanbanBoardError: 'kanban-board-error',
  kanbanBoardEmpty: 'kanban-board-empty',
  kanbanBoardUnconfigured: 'kanban-board-unconfigured',
  kanbanBoardConfigure: 'kanban-board-configure',
  kanbanBoardRetry: 'kanban-board-retry',
  /** Short message at the bottom of the board and its `Undo` (NEKODE-277). */
  kanbanNotice: 'kanban-notice',
  kanbanNoticeUndo: 'kanban-notice-undo',
  /** `Use a local task list` beside a missing `local-file` task file (spec project-home Edge cases). */
  kanbanBoardUseLocal: 'kanban-board-use-local',
  kanbanBoardRefresh: 'kanban-board-refresh',
  /** Handoff availability notices under the board header (stage 1). */
  kanbanHandoffNotConfigured: 'kanban-handoff-not-configured',
  kanbanHandoffConfigure: 'kanban-handoff-configure',
  kanbanHandoffError: 'kanban-handoff-error',
  kanbanHandoffRetry: 'kanban-handoff-retry',
  kanbanHandoffWarnings: 'kanban-handoff-warnings',
  kanbanHandoffEmpty: 'kanban-handoff-empty',
  /** Grouped list of the loaded items. */
  kanbanList: 'kanban-list',
  /** Sort select and direction toggle for Kanban list. */
  kanbanSortBy: 'kanban-sort-by',
  kanbanSortDirection: 'kanban-sort-direction',
  /** Search input for Kanban tasks in toolbar. */
  kanbanSearchInput: 'kanban-search-input',
  /** Header control that opens the New task form. */
  kanbanNewTask: 'kanban-new-task',
  /** Toolbar microphone: a task from speech without the form. */
  kanbanSpokenTask: 'kanban-spoken-task',
  kanbanSpokenTaskLevel: 'kanban-spoken-task-level',
  kanbanSpokenTaskCancel: 'kanban-spoken-task-cancel',
  kanbanSpokenTaskStatus: 'kanban-spoken-task-status',
  /** New task form under the board header. */
  kanbanNewTaskForm: 'kanban-new-task-form',
  kanbanNewTaskStatus: 'kanban-new-task-status',
  kanbanNewTaskPriority: 'kanban-new-task-priority',
  kanbanNewTaskTitle: 'kanban-new-task-title',
  kanbanNewTaskDescription: 'kanban-new-task-description',
  kanbanNewTaskCreate: 'kanban-new-task-create',
  kanbanNewTaskCancel: 'kanban-new-task-cancel',
  kanbanNewTaskDictation: 'kanban-new-task-dictation',
  kanbanNewTaskDictationError: 'kanban-new-task-dictation-error',
  kanbanNewTaskAiDictation: 'kanban-new-task-ai-dictation',
  kanbanNewTaskAiDictationError: 'kanban-new-task-ai-dictation-error',
  kanbanNewTaskAiUndo: 'kanban-new-task-ai-undo',
  kanbanNewTaskAiInsert: 'kanban-new-task-ai-insert',
  kanbanNewTaskError: 'kanban-new-task-error',
  /** New task Parent select; only for a source with subtasks (NEKODE-212). */
  kanbanNewTaskParent: 'kanban-new-task-parent',
  /** Item review opened from the board or the list. Status and priority can change there. */
  kanbanReview: 'kanban-review',
  kanbanReviewBack: 'kanban-review-back',
  kanbanReviewTitle: 'kanban-review-title',
  kanbanReviewDescription: 'kanban-review-description',
  kanbanReviewStatus: 'kanban-review-status',
  kanbanReviewPriority: 'kanban-review-priority',
  kanbanReviewError: 'kanban-review-error',
  kanbanReviewPriorityError: 'kanban-review-priority-error',
  kanbanReviewEdit: 'kanban-review-edit',
  kanbanReviewEditForm: 'kanban-review-edit-form',
  kanbanReviewEditTitle: 'kanban-review-edit-title',
  kanbanReviewEditDescription: 'kanban-review-edit-description',
  kanbanReviewEditNote: 'kanban-review-edit-note',
  kanbanReviewEditSave: 'kanban-review-edit-save',
  kanbanReviewEditCancel: 'kanban-review-edit-cancel',
  kanbanReviewEditError: 'kanban-review-edit-error',
  kanbanReviewCommentsEmpty: 'kanban-review-comments-empty',
  kanbanReviewCommentsList: 'kanban-review-comments-list',
  kanbanReviewCommentsError: 'kanban-review-comments-error',
  /** Review subtask parts (NEKODE-212): the parent line, its button, the select and its error. */
  kanbanReviewParentLine: 'kanban-review-parent-line',
  kanbanReviewParentOpen: 'kanban-review-parent-open',
  kanbanReviewParent: 'kanban-review-parent',
  kanbanReviewParentError: 'kanban-review-parent-error',
  /** Review `Subtasks` section and its `New subtask` button. */
  kanbanReviewSubtasks: 'kanban-review-subtasks',
  kanbanReviewNewSubtask: 'kanban-review-new-subtask',
  /** Start confirmation. Rendered by the app shell, not inside the board. */
  kanbanStartDialog: 'kanban-start-dialog',
  kanbanStartMenu: 'kanban-start-menu',
  kanbanStartMenuStart: 'kanban-start-menu-start',
  kanbanStartMenuDraft: 'kanban-start-menu-draft',
  kanbanStartTask: 'kanban-start-task',
  kanbanStartLoading: 'kanban-start-loading',
  kanbanStartEmpty: 'kanban-start-empty',
  kanbanStartError: 'kanban-start-error',
  kanbanStartRunning: 'kanban-start-running',
  kanbanStartOpenSession: 'kanban-start-open-session',
  kanbanStartCancel: 'kanban-start-cancel',
  kanbanStartConfirm: 'kanban-start-confirm',
  kanbanStartConfigure: 'kanban-start-configure',
  /** Resume modal (automatic context, kanban task launch amendment).
      Rendered by the app shell, not inside the board. */
  kanbanResumeDialog: 'kanban-resume-dialog',
  kanbanResumeTask: 'kanban-resume-task',
  /** Draft variant: the instruction is pasted, not sent. */
  kanbanResumeDraftHint: 'kanban-resume-draft-hint',
  kanbanResumeLoading: 'kanban-resume-loading',
  kanbanResumeError: 'kanban-resume-error',
  kanbanResumeConfigure: 'kanban-resume-configure',
  kanbanResumeRefresh: 'kanban-resume-refresh',
  /** No context matches the full task ref. */
  kanbanResumeEmpty: 'kanban-resume-empty',
  /** Read-only identity and path of the unique matching context. */
  kanbanResumeContext: 'kanban-resume-context',
  kanbanResumeBlocked: 'kanban-resume-blocked',
  /** Multiple matches block launch and identify the conflicting records/files. */
  kanbanResumeAmbiguous: 'kanban-resume-ambiguous',
  /** Rejected files with their visible reason. */
  kanbanResumeWarnings: 'kanban-resume-warnings',
  kanbanResumeMenu: 'kanban-resume-menu',
  kanbanResumeMenuResume: 'kanban-resume-menu-resume',
  kanbanResumeMenuDraft: 'kanban-resume-menu-draft',
  kanbanResumeCancel: 'kanban-resume-cancel',
  /** Confirm of a Resume launch. Disabled until the scan, file and profile hold. */
  kanbanResumeConfirm: 'kanban-resume-confirm',
  /** Resume modal: shown when the project has no agent profiles. */
  kanbanResumeProfilesEmpty: 'kanban-resume-profiles-empty',
  /** Resume modal: opens Project Settings on the Agents tab. */
  kanbanResumeConfigureAgents: 'kanban-resume-configure-agents',
  /** Resume modal: the agent-profile load failed. */
  kanbanResumeProfileError: 'kanban-resume-profile-error',
  /** Shell tab: detecting indicator, per-project select, custom path add. */
  settingsShellDetecting: 'settings-shell-detecting',
  settingsShellSelect: 'settings-shell-select',
  settingsShellSave: 'settings-shell-save',
  settingsShellSaved: 'settings-shell-saved',
  settingsShellCustomInput: 'settings-shell-custom-input',
  settingsShellCustomAdd: 'settings-shell-custom-add',
  /** Action form icon picker: preset select and the custom-emoji input. */
  settingsActionIconSelect: 'settings-action-icon-select',
  settingsActionIconEmoji: 'settings-action-icon-emoji',
  settingsActionIconPreview: 'settings-action-icon-preview',
  /** Action form group field (optional group name) and its suggestion list. */
  settingsActionGroup: 'settings-action-group',
  settingsActionGroupOptions: 'settings-action-group-options',
  /** App Settings: terminal font size select. */
  settingsTerminalFontSize: 'settings-terminal-font-size',
  /** App Settings: SSH session tile template field (spec ssh-session-tile-format). */
  settingsMainBranches: 'settings-main-branches',
  settingsMainBranchesSave: 'settings-main-branches-save',
  settingsMainBranchesReset: 'settings-main-branches-reset',
  settingsSshTileTemplate: 'settings-ssh-tile-template',
  settingsSshTileTemplateSave: 'settings-ssh-tile-template-save',
  settingsSshTileTemplateReset: 'settings-ssh-tile-template-reset',
  settingsSshTileTemplateError: 'settings-ssh-tile-template-error',
  settingsSshTileTemplateLegend: 'settings-ssh-tile-template-legend',
  settingsActionBarLayout: 'settings-action-bar-layout',
  settingsActionBarLayoutSave: 'settings-action-bar-layout-save',
  settingsActionBarLayoutReset: 'settings-action-bar-layout-reset',
  settingsActionBarLayoutError: 'settings-action-bar-layout-error',
  settingsActionBarLayoutLegend: 'settings-action-bar-layout-legend',
  /** App Settings: how the Sessions view joins sessions of one project. */
  settingsSessionGroups: 'settings-session-groups',
  settingsTerminalKeypadVisible: 'settings-terminal-keypad-visible',
  settingsTerminalCopyAllNormalBuffer: 'settings-terminal-copy-all-normal-buffer',
  /** Project Settings: project color section. */
  settingsProjectColorSection: 'settings-project-color-section',
  /** Project Settings Shell tab: read-only Environment group (spec project-environment-clarity 9). */
  settingsShellEnvironment: 'settings-shell-environment',
  /** Global Agents form: host-program warning below Command (spec project-environment-clarity 14). */
  settingsAgentCommandWarning: 'settings-agent-command-warning',
  settingsAgentHeadlessManual: 'settings-agent-headless-manual',
  settingsAgentHeadlessResult: 'settings-agent-headless-result',
  settingsAgentHeadlessCancel: 'settings-agent-headless-cancel',
  terminalContextMenu: 'terminal-context-menu',
  terminalContextCopy: 'terminal-context-copy',
  terminalContextPaste: 'terminal-context-paste',
  terminalContextPasteThroughProgram: 'terminal-context-paste-through-program',
  terminalContextSelectAll: 'terminal-context-select-all',
  terminalContextCopyAll: 'terminal-context-copy-all',
  terminalCopyNotice: 'terminal-copy-notice',
} as const

/** Test ids that depend on record ids (projects/chats/sessions/paths). */
export const testIdFor = {
  projectRow: (projectId: string): string => `project-row-${projectId}`,
  projectSection: (section: string): string => `project-section-${section}`,
  toggleFavoriteProject: (projectId: string): string => `toggle-favorite-project-${projectId}`,
  projectSelect: (projectId: string): string => `project-select-${projectId}`,
  projectAvatar: (projectId: string): string => `project-avatar-${projectId}`,
  /** Environment badge of a project row (spec project-environment-clarity 7). */
  projectEnvironmentBadge: (projectId: string): string => `project-environment-badge-${projectId}`,
  projectBranch: (projectId: string): string => `project-branch-${projectId}`,
  projectToggle: (projectId: string): string => `project-toggle-${projectId}`,
  projectChats: (projectId: string): string => `project-chats-${projectId}`,
  projectFiles: (projectId: string): string => `project-files-${projectId}`,
  removeProject: (projectId: string): string => `remove-project-${projectId}`,
  chatRow: (chatId: string): string => `chat-row-${chatId}`,
  chatRenameInput: (chatId: string): string => `chat-rename-input-${chatId}`,
  /** Hover close control on a chat row (opens the close-chat confirmation). */
  chatClose: (chatId: string): string => `chat-close-${chatId}`,
  /** Attention badge dot on a chat row (chat attention badge spec). */
  chatAttentionBadge: (chatId: string): string => `chat-attention-badge-${chatId}`,
  chatActivity: (chatId: string): string => `chat-activity-${chatId}`,
  chatStatusDot: (chatId: string): string => `chat-status-dot-${chatId}`,
  chatTaskProgress: (chatId: string): string => `chat-task-progress-${chatId}`,
  /** Context-token readout on a session tile (Claude Code sessions). */
  chatContext: (chatId: string): string => `chat-context-${chatId}`,
  chatTime: (chatId: string): string => `chat-time-${chatId}`,
  terminalView: (chatId: string): string => `terminal-view-${chatId}`,
  bottomTab: (tabId: string): string => `bottom-tab-${tabId}`,
  bottomTabClose: (tabId: string): string => `bottom-tab-close-${tabId}`,
  bottomTerminal: (tabId: string): string => `bottom-terminal-${tabId}`,
  /** File tree entry row (entry ids carry their '/'-separated relative path). */
  fileEntry: (relativePath: string): string => `file-entry-${relativePath}`,
  /** File tab of the tab strip (ids carry the '/'-separated relative path). */
  tabFile: (relativePath: string): string => `tab-file-${relativePath}`,
  /** Close control of a file tab. */
  tabFileClose: (relativePath: string): string => `tab-close-${relativePath}`,
  /** Main-surface pane of one open file tab (hidden view when inactive). */
  filePreviewPane: (relativePath: string): string => `file-preview-pane-${relativePath}`,
  /** Kanban settings config field widget, keyed by the manifest field key. */
  kanbanField: (key: string): string => `settings-kanban-field-${key}`,
  /** "stored" indicator beside a secret field that holds a value in main. */
  kanbanSecretStored: (key: string): string => `settings-kanban-secret-stored-${key}`,
  /** Task progress settings config field widget, keyed by the manifest field key. */
  taskProgressField: (key: string): string => `settings-task-progress-field-${key}`,
  /** One project offered by Copy from project, keyed by project id. */
  taskProgressCopySource: (projectId: string): string =>
    `settings-task-progress-copy-source-${projectId}`,
  /** One work item on the list, keyed by its ref (Plane slug). */
  kanbanItem: (ref: string): string => `kanban-item-${ref}`,
  /** Slug column. Opens the review. Not underlined. */
  kanbanItemRef: (ref: string): string => `kanban-item-ref-${ref}`,
  /** Title column. Opens the review. Not underlined. */
  kanbanItemTitle: (ref: string): string => `kanban-item-title-${ref}`,
  /** Priority cell of a row: the dot and label, or empty for None. */
  kanbanItemPriority: (ref: string): string => `kanban-item-priority-${ref}`,
  /** `Subtask` text of a row whose parent is not on the board (NEKODE-212). */
  kanbanItemSubtask: (ref: string): string => `kanban-item-subtask-${ref}`,
  /** Number of subtasks of a parent (NEKODE-325); absent without subtasks. */
  kanbanItemSubtaskCount: (ref: string): string => `kanban-item-subtask-count-${ref}`,
  /** Arrow that folds the subtasks of a parent (NEKODE-325). */
  kanbanSubtasksToggle: (ref: string): string => `kanban-subtasks-toggle-${ref}`,
  /** Quiet row of a parent that the group of the state does not list (NEKODE-325). */
  kanbanContextItem: (stateId: string, ref: string): string =>
    `kanban-context-item-${stateId}-${ref}`,
  /** One child button in the review `Subtasks` section, keyed by the child ref. */
  kanbanReviewSubtask: (ref: string): string => `kanban-review-subtask-${ref}`,
  /** `Draft` mark of a row whose task has an unsaved edit. */
  kanbanItemDraft: (ref: string): string => `kanban-item-draft-${ref}`,
  /** Coloured priority dot of a row; absent for None. */
  kanbanItemPriorityDot: (ref: string): string => `kanban-item-priority-dot-${ref}`,
  /** Visible Start control. Opens the launch confirmation in the app shell. */
  kanbanItemStart: (ref: string): string => `kanban-item-start-${ref}`,
  /** Visible Resume control. Opens the Resume and handoff confirmation. */
  kanbanItemResume: (ref: string): string => `kanban-item-resume-${ref}`,
  /** Chevron of the Resume split control. Opens the launch-variant menu. */
  kanbanResumeOptions: (ref: string): string => `kanban-resume-options-${ref}`,
  /** One agent profile radio in the Start confirmation. */
  kanbanStartProfile: (profileId: string): string => `kanban-start-profile-${profileId}`,
  /** One agent profile item in the New Chat menu. */
  newChatAgentProfile: (profileId: string): string => `new-chat-agent-profile-${profileId}`,
  /** One agent profile radio in the Resume modal. */
  kanbanResumeProfile: (profileId: string): string => `kanban-resume-profile-${profileId}`,
  /** One state group in the list view, keyed by the adapter state id. */
  kanbanListGroup: (stateId: string): string => `kanban-list-group-${stateId}`,
  /** Toggle button for collapsing or expanding a state group in the list view. */
  kanbanGroupToggle: (stateId: string): string => `kanban-group-toggle-${stateId}`,
  /** Single comment container in the task review. */
  kanbanReviewComment: (commentId: string): string => `kanban-review-comment-${commentId}`,
  /** Custom action button in the action bar. */
  actionButton: (actionId: string): string => `action-button-${actionId}`,
  /** Group trigger in the action bar, labeled with the group name (action-groups spec). */
  actionGroup: (groupName: string): string => `action-group-${groupName}`,
  /** Menu opened from a group trigger in the action bar. */
  actionGroupMenu: (groupName: string): string => `action-group-menu-${groupName}`,
}
