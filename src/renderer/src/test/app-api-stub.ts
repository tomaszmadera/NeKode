// Shared window.app API stub for renderer tests. The full surface resolves
// with neutral values; per-file differences are explicit overrides spread
// after the factory call in each test file (Stage 2 W16). One definition so
// the copies that used to live in eight test files cannot drift.

import {
  AGENT_SKILL_FILE_PATH,
  type AppApi,
  emptyGitWorktree,
  type KanbanSkillPreview,
  WORK_RECORD_SKILL_FILE_PATH,
  type WorkRecordSkillPreview,
} from '@shared/ipc-contract'
import { vi } from 'vitest'
import { createDictationApiStub } from './dictation-api-stub'

/** A `kanban:skillPreview` result for a new file; tests override fields. */
export function skillPreviewStub(overrides: Partial<KanbanSkillPreview> = {}): KanbanSkillPreview {
  return {
    path: AGENT_SKILL_FILE_PATH,
    origin: 'local-file',
    sourceName: 'Local file',
    exists: false,
    current: null,
    text: '---\nname: nekode-tasks\n---\n\n# NeKode tasks\n',
    token: 'c'.repeat(64),
    ...overrides,
  }
}

/** A `resumeSources:skillPreview` result for a new file; tests override fields. */
export function workRecordSkillPreviewStub(
  overrides: Partial<WorkRecordSkillPreview> = {},
): WorkRecordSkillPreview {
  return {
    path: WORK_RECORD_SKILL_FILE_PATH,
    origin: 'local-progress',
    sourceName: 'Local work record',
    exists: false,
    current: null,
    text: '---\nname: nekode-work-record\n---\n\n# NeKode work record\n',
    token: 'd'.repeat(64),
    ...overrides,
  }
}

export function createAppApiStub(): AppApi {
  return {
    resumeSources: {
      list: vi.fn().mockResolvedValue({ revision: 1, templates: [] }),
      put: vi.fn(),
      duplicate: vi.fn(),
      delete: vi.fn(),
      restore: vi.fn(),
      test: vi.fn(),
      cancel: vi.fn().mockResolvedValue(undefined),
      onChanged: vi.fn(() => () => undefined),
      bind: vi.fn(async (projectId: string, templateId: string | null) => ({
        projectId,
        templateId,
      })),
      binding: vi.fn(async (projectId: string) => ({ projectId, templateId: null })),
      usage: vi.fn(async (templateId: string) => ({ templateId, projects: [] })),
      availability: vi.fn(async () => ({ candidates: [], rejections: [] })),
      discover: vi.fn(async (projectId: string) => ({
        projectId,
        templateId: 'agent-harness',
        revision: 1,
        candidates: [],
        rejections: [],
      })),
      prepare: vi.fn(async () => 'Resume task demo'),
      importLegacy: vi.fn(async () => null),
      skillPreview: vi.fn(async () => workRecordSkillPreviewStub()),
      writeSkill: vi.fn().mockResolvedValue(undefined),
    },
    window: {
      copyScreenshot: vi.fn().mockResolvedValue(undefined),
    },
    appUpdate: {
      latest: vi.fn().mockResolvedValue({ canInstall: false, version: null, error: null }),
      download: vi.fn().mockResolvedValue(undefined),
      launch: vi.fn().mockResolvedValue(undefined),
    },
    usage: {
      listAdapters: vi.fn().mockResolvedValue([]),
      getSettings: vi.fn().mockResolvedValue({
        connections: [],
        pin: null,
        export: { enabled: false, path: null },
      }),
      saveSettings: vi.fn(),
      read: vi
        .fn()
        .mockResolvedValue({ connections: [], pin: null, cacheError: null, exportError: null }),
      refresh: vi
        .fn()
        .mockResolvedValue({ connections: [], pin: null, cacheError: null, exportError: null }),
      test: vi.fn(),
      pickFile: vi.fn(),
      getEnabled: vi.fn().mockResolvedValue(false),
      setEnabled: vi.fn((enabled: boolean) => Promise.resolve(enabled)),
    },
    dictation: createDictationApiStub(),
    actions: {
      list: vi.fn().mockResolvedValue({ actions: [], files: [] }),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
      execute: vi.fn(),
      status: vi.fn(),
      trust: vi.fn(),
      moveToFile: vi.fn(),
      createFile: vi.fn(),
      onChanged: vi.fn(() => () => undefined),
    },
    projects: {
      wslDirectories: vi.fn(() => Promise.resolve([])),
      wslDistributions: vi.fn().mockResolvedValue([]),
      addWsl: vi.fn(),
      addSsh: vi.fn(),
      list: vi.fn().mockResolvedValue([]),
      add: vi.fn().mockResolvedValue(null),
      remove: vi.fn().mockResolvedValue(undefined),
    },
    chats: {
      list: vi.fn().mockResolvedValue([]),
      create: vi.fn().mockResolvedValue({ id: 't9', projectId: 'p1', name: 'PowerShell' }),
      createWithAgent: vi.fn().mockResolvedValue({ id: 't9', projectId: 'p1', name: 'PowerShell' }),
      remove: vi.fn().mockResolvedValue(undefined),
      rename: vi.fn(),
      setHidden: vi.fn(),
      contextUsage: vi.fn().mockResolvedValue({}),
    },
    state: {
      get: vi.fn().mockResolvedValue(null),
      set: vi.fn().mockResolvedValue(undefined),
    },
    terminals: {
      create: vi.fn().mockResolvedValue('term-1'),
      write: vi.fn().mockResolvedValue(undefined),
      resize: vi.fn().mockResolvedValue(undefined),
      shellName: vi.fn().mockResolvedValue('PowerShell'),
      commandState: vi.fn().mockResolvedValue('running'),
      shellList: vi.fn().mockResolvedValue([]),
      // Shell tab detection (spec project-shell-selection): Project Settings
      // opens on the Shell tab and runs one detection on entry.
      shellDetect: vi.fn().mockResolvedValue([{ id: 'default', label: 'PowerShell' }]),
      shellAddCustom: vi.fn().mockResolvedValue({ id: 'default', label: 'PowerShell' }),
      terminate: vi.fn().mockResolvedValue(undefined),
      pasteImage: vi.fn().mockResolvedValue('/home/user/.cache/nekode/paste/clip.png'),
      onData: vi.fn().mockReturnValue(() => undefined),
      onExit: vi.fn().mockReturnValue(() => undefined),
    },
    git: {
      getStatus: vi
        .fn()
        .mockResolvedValue({ branch: 'main', dirty: false, worktree: emptyGitWorktree() }),
      fileStatuses: vi.fn().mockResolvedValue({}),
      fileChanges: vi.fn().mockResolvedValue({ kind: 'none' }),
      branches: vi.fn().mockResolvedValue({ folder: null, worktrees: [] }),
      sync: vi.fn().mockResolvedValue(undefined),
    },
    files: {
      list: vi.fn().mockResolvedValue([]),
      read: vi.fn().mockResolvedValue({ kind: 'text', content: '', language: null }),
      openHtml: vi.fn().mockResolvedValue(undefined),
      openExternal: vi.fn().mockResolvedValue(undefined),
      openRoot: vi.fn().mockResolvedValue(undefined),
      showInFolder: vi.fn().mockResolvedValue(undefined),
      trash: vi.fn().mockResolvedValue(undefined),
      openInWindow: vi.fn().mockResolvedValue(undefined),
      classifyTerminalLine: vi.fn().mockResolvedValue({ projectId: null, links: [] }),
      openHostPath: vi.fn().mockResolvedValue(undefined),
    },
    kanban: {
      adaptersList: vi.fn().mockResolvedValue([]),
      getConfig: vi.fn().mockResolvedValue({ adapterId: null, values: {}, secretKeys: [] }),
      setConfig: vi.fn().mockResolvedValue(undefined),
      test: vi.fn().mockResolvedValue(undefined),
      listBoard: vi.fn().mockResolvedValue({ states: [], items: [] }),
      createItem: vi.fn(),
      updateItem: vi.fn(),
      getItem: vi.fn(),
      getComments: vi.fn().mockResolvedValue([]),
      bindLocalFile: vi.fn().mockResolvedValue(undefined),
      skillPreview: vi.fn().mockResolvedValue(skillPreviewStub()),
      writeSkill: vi.fn().mockResolvedValue(undefined),
      launchTask: vi.fn(),
    },
    plugins: {
      list: vi.fn().mockResolvedValue([]),
      setEnabled: vi.fn().mockResolvedValue(undefined),
      restart: vi.fn().mockResolvedValue(undefined),
      saveConfig: vi.fn().mockResolvedValue(undefined),
      saveSlots: vi.fn().mockResolvedValue(undefined),
      invokeAction: vi.fn().mockResolvedValue(undefined),
      setQuickNotesQuitWarning: vi.fn().mockResolvedValue(undefined),
      quickNotes: vi.fn().mockResolvedValue({ kind: 'list', notes: [], hasMore: false }),
      openLink: vi.fn().mockResolvedValue(undefined),
      pickFile: vi.fn().mockResolvedValue(null),
      legacyAdapters: vi.fn().mockResolvedValue([]),
      environmentOptions: vi.fn().mockResolvedValue([{ value: 'local', label: 'This computer' }]),
      install: vi.fn().mockResolvedValue({ status: 'canceled' }),
      confirmInstall: vi.fn().mockResolvedValue(undefined),
      checkUpdates: vi.fn().mockResolvedValue(undefined),
      prepareUpdate: vi.fn().mockResolvedValue({
        token: 'tok',
        id: 'example',
        name: 'Example',
        version: '1.1.0',
        installedVersion: '1.0.0',
        sourceDir: '/source/example',
      }),
      confirmUpdate: vi.fn().mockResolvedValue(undefined),
      remove: vi.fn().mockResolvedValue(undefined),
      reload: vi.fn().mockResolvedValue(undefined),
      setActiveProject: vi.fn().mockResolvedValue(undefined),
      projectOverrides: vi.fn().mockResolvedValue({}),
      saveProjectOverrides: vi.fn().mockResolvedValue(undefined),
      onChanged: vi.fn(() => () => undefined),
    },
    notifications: {
      show: vi.fn(async (input) => ({
        ...input,
        id: 'n1',
        createdAt: '2026-12-19T10:00:00.000Z',
        source: { type: 'app' as const },
        read: false,
      })),
      list: vi.fn().mockResolvedValue({ notifications: [], unreadCount: 0 }),
      dismiss: vi.fn().mockResolvedValue(undefined),
      clear: vi.fn().mockResolvedValue(undefined),
      markAllRead: vi.fn().mockResolvedValue(undefined),
      onChanged: vi.fn(() => () => undefined),
    },
    taskProgress: {
      adaptersList: vi.fn().mockResolvedValue({ adapters: [], warnings: [] }),
      getBinding: vi.fn().mockResolvedValue({ adapterId: null, config: {} }),
      saveBinding: vi.fn().mockResolvedValue(undefined),
      test: vi.fn(),
      observe: vi.fn().mockResolvedValue(undefined),
      get: vi.fn().mockResolvedValue(null),
      refresh: vi.fn().mockResolvedValue(true),
      onChanged: vi.fn(() => () => undefined),
    },
    agentProfiles: {
      get: vi.fn().mockResolvedValue({ defaultId: null, profiles: [] }),
      libraryGet: vi.fn().mockResolvedValue({ version: 1, profiles: [] }),
      templatesGet: vi.fn().mockResolvedValue([]),
      put: vi.fn().mockResolvedValue({ version: 1, profiles: [] }),
      delete: vi.fn().mockResolvedValue({ version: 1, profiles: [] }),
      selectionGet: vi.fn().mockResolvedValue({ version: 1, selectedIds: [], defaultId: null }),
      selectionSet: vi.fn().mockResolvedValue({ version: 1, selectedIds: [], defaultId: null }),
      assertRemovable: vi.fn().mockResolvedValue(undefined),
      testHeadless: vi.fn().mockResolvedValue({ text: 'OK' }),
    },
    ai: {
      selectionGet: vi
        .fn()
        .mockResolvedValue({ version: 1, defaultProfileId: null, consumers: {} }),
      selectionSet: vi.fn(async (input) => ({ version: 1, ...input })),
      projectSelectionGet: vi
        .fn()
        .mockResolvedValue({ version: 1, defaultProfileId: null, consumers: {} }),
      projectSelectionSet: vi.fn(async (_projectId, input) => ({ version: 1, ...input })),
      consumersList: vi.fn().mockResolvedValue([]),
      run: vi.fn().mockResolvedValue({ text: '' }),
      cancel: vi.fn().mockResolvedValue(undefined),
    },
    dialogs: {
      pickDirectory: vi.fn().mockResolvedValue(null),
    },
  }
}
