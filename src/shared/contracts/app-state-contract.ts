// Keys of the flat app_state key–value store (spec Data/API). Shared so the
// renderer persists with the same keys the main process cleans up.
export const APP_STATE_KEY = {
  dictationEnabled: 'dictation.enabled',
  dictationDesktop: 'dictation.desktop',
  dictationLanguage: 'dictation.language',
  dictationModel: 'dictation.model',
  dictationTimeoutSeconds: 'dictation.timeoutSeconds',
  dictationActiveProvider: 'dictation.activeProvider',
  dictationPostProcessingMode: 'dictation.postProcessing.mode',
  dictationPostProcessingLevel: 'dictation.postProcessing.level',
  dictationPostProcessingModel: 'dictation.postProcessing.model',
  dictationPostProcessingApiKey: 'dictation.postProcessing.apiKey',
  /** JSON containing state and checkedAt only. Historical, not startup readiness. */
  dictationStatus: 'dictation.status',
  selectedProjectId: 'selection.projectId',
  selectedChatId: 'selection.chatId',
  leftRegionWidth: 'region.left.width',
  bottomRegionHeight: 'region.bottom.height',
  /** '1' open, '0' hidden. Missing or any other value means hidden. */
  bottomRegionOpen: 'region.bottom.open',
  /** `two` or `three`. Missing or any other value means two-panel. */
  workspaceLayout: 'region.layout',
  rightRegionWidth: 'region.right.width',
  /** '1' shown, '0' hidden. Missing or any other value means shown. */
  leftRegionOpen: 'region.left.open',
  /** '1' shown, '0' hidden. Missing or any other value means shown. */
  rightRegionOpen: 'region.right.open',
  /** Last confirmed Add Project dialog directory: the next dialog's defaultPath. */
  projectsLastDirectory: 'projects.lastDirectory',
  /** '1' sends Handoff/Resume commands straight to the PTY; missing means paste-only. */
  autoSendHandoffResume: 'handoffResume.autoSend',
  /**
   * Multiline Handoff instruction shared by every project (NEKODE-172).
   * Missing or blank means the built-in default `Write a handoff`.
   */
  handoffInstruction: 'instructions.handoff',
  /**
   * Multiline Continue instruction shared by every project (NEKODE-172).
   * Missing or blank means the built-in default `Continue`.
   */
  continueInstruction: 'instructions.continue',
  /**
   * Multiline Start instruction shared by every project (NEKODE-187), with
   * `{ref}`, `{title}`, `{description}` and `{url}`. Missing or blank means the default.
   */
  startInstruction: 'instructions.start',
  /**
   * Multiline Resume instruction shared by every project (NEKODE-187), with
   * `{taskPath}`. Missing or blank means `Resume task {taskPath}`.
   */
  resumeInstruction: 'instructions.resume',
  /**
   * Multiline AI Dictation instruction (spec kanban-ai-dictation rule 10).
   * Missing or blank means the built-in default.
   */
  aiDictationInstruction: 'instructions.aiDictation',
  /** JSON ResumeMigrationNotice of differing pre-NEKODE-187 prompts; empty means dismissed. */
  resumeMigration: 'instructions.resumeMigration',
  /** '1' after the ready Local work record source was seeded once into the library. */
  resumeSourcesLocalPresetSeeded: 'resume.sources.localPresetSeeded',
  /** '0' disables the Ctrl+Tab chat switch; missing or '1' means enabled. */
  chatSwitchEnabled: 'chatSwitch.enabled',
  /** '0' hides attention badges on unselected chat rows; missing or '1' means shown. */
  attentionBadgeEnabled: 'attention.badgeEnabled',
  /** '0' silences the attention chime for unselected chats; missing or '1' means on. */
  attentionChimeEnabled: 'attention.chimeEnabled',
  /** '0' silences the attention chime for the selected chat; missing or '1' means on. */
  attentionActiveChimeEnabled: 'attention.activeChimeEnabled',
  /** '0' hides the attention indicator on the selected chat's row; missing or '1' means shown. */
  attentionActiveIndicatorEnabled: 'attention.activeIndicatorEnabled',
  /**
   * Second line of SSH session tiles (spec ssh-session-tile-format), with
   * `{user}`, `{host}`, `{port}`, `{destination}`, `{folder}`, `{path}` and
   * `{badge}`. Missing or blank means `{destination}:{folder} {badge}`.
   */
  sshSessionTileTemplate: 'sessionTiles.sshTemplate',
  /**
   * Action row layout template shared by every project (spec action-bar-layout),
   * with `{newChat}`, `{handoff}`, `{resume}`, `{stop}`, `{continue}`, `{copy}`,
   * `{paste}`, `{actions}` and `{spacer}`. Missing or blank means the default.
   */
  actionBarLayout: 'actionBar.layout',
  /**
   * Comma separated branches the Projects list does not show (spec left-panel,
   * Project row). Missing or blank means `main, master, develop`.
   */
  mainBranches: 'git.mainBranches',
  /**
   * JSON array of absolute executable paths the user added as custom shells
   * (spec project-shell-selection). App-level, shared across projects;
   * re-validated (dead paths pruned) on every shell detection run.
   */
  customShells: 'shells.custom',
} as const

/**
 * Per-project handoff directory setting key (spec handoff-resume-flow
 * Business rules). Empty or missing value means unconfigured; relative
 * values resolve against the project root at listing time.
 */
export function projectHandoffDirKey(projectId: string): string {
  return `project.handoffDir:${projectId}`
}

/** Per-project Kanban adapter binding key (spec kanban-adapter-interface Business rules). */
export function projectKanbanAdapterKey(projectId: string): string {
  return `project.kanbanAdapter:${projectId}`
}

/** Per-project Kanban adapter config JSON key (field values, secrets included). */
export function projectKanbanConfigKey(projectId: string): string {
  return `project.kanbanConfig:${projectId}`
}

/** Per-project task progress adapter id (spec task-progress-adapters Data/API). */
export function projectTaskProgressAdapterKey(projectId: string): string {
  return `project.taskProgressAdapter:${projectId}`
}

/** Per-project task progress adapter field values (JSON object of strings). */
export function projectTaskProgressConfigKey(projectId: string): string {
  return `project.taskProgressConfig:${projectId}`
}

/**
 * Task progress binding keys are written only through the validated
 * taskProgress:* channels (spec Authorization), never via generic state IPC.
 */
export function isTaskProgressStateKey(key: string): boolean {
  return (
    key.startsWith('project.taskProgressAdapter:') || key.startsWith('project.taskProgressConfig:')
  )
}

/** Plugin settings JSON (spec plugin-system Data/API); secrets stored encrypted. */
export const PLUGINS_STATE_KEY = 'plugins.state'
/** Per-project plugin overrides: `project.plugins:<projectId>` (plugin-system rule 23). */
export const PROJECT_PLUGINS_KEY_PREFIX = 'project.plugins:'

/** Keys that carry secret values and must never be accessed via generic state IPC. */
export function isSecretStateKey(key: string): boolean {
  return (
    key.startsWith('usage.') ||
    key === 'project.kanbanConfig' ||
    key.startsWith('project.kanbanConfig:') ||
    key.startsWith('dictation.providerConfig:') ||
    key === APP_STATE_KEY.dictationPostProcessingApiKey ||
    // Plugin settings carry encrypted secrets and are written only through
    // the validated plugins:* channels (plugin-system Data/API).
    key === PLUGINS_STATE_KEY ||
    key.startsWith(PROJECT_PLUGINS_KEY_PREFIX)
  )
}

/**
 * Per-project shell choice key (spec project-shell-selection). The stored
 * value is a `ShellChoice` id; empty or missing means `default` (the
 * platform default shell, unchanged behavior).
 */
export function projectShellKey(projectId: string): string {
  return `project.shell:${projectId}`
}

export function dictationProviderConfigKey(providerId: string): string {
  return `dictation.providerConfig:${providerId}`
}

/**
 * Per-project color key (hex string from PROJECT_COLOR_PALETTE or custom).
 * Missing or empty value means automatic (deterministic hash).
 */
export function projectColorKey(projectId: string): string {
  return `project.color:${projectId}`
}

/** Per-project list of main branches. Missing or blank means the App Settings list. */
export function projectMainBranchesKey(projectId: string): string {
  return `project.mainBranches:${projectId}`
}

/**
 * Per-project favorite flag (left-panel spec, NEKODE-228). `true` marks a
 * favorite; any other value, or no row, means not a favorite.
 */
export function projectFavoriteKey(projectId: string): string {
  return `project.favorite:${projectId}`
}

/** The Projects view's collapsible sections when favorites exist (NEKODE-228). */
export type ProjectListSection = 'favorites' | 'other'

/** Collapse flag of one Projects view section: `true` collapsed, otherwise expanded. */
export function projectSectionCollapsedKey(section: ProjectListSection): string {
  return `projects.section.${section}.collapsed`
}

/** Custom Linux shells belong to one project and its persisted distribution. */
export function projectWslShellsKey(projectId: string): string {
  return `project.wslShells:${projectId}`
}
