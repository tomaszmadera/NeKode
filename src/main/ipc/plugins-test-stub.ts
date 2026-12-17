import { vi } from 'vitest'
import type { AppServices } from './service-registry'

export function pluginsTestStub(): AppServices['plugins'] {
  return {
    list: vi.fn(() => []),
    setEnabled: vi.fn(async () => undefined),
    restart: vi.fn(async () => undefined),
    saveConfig: vi.fn(),
    saveSlots: vi.fn(),
    invokeAction: vi.fn(async () => undefined),
    quickNotes: vi.fn(),
    quickNotesQuitWarning: false,
    setQuickNotesQuitWarning: vi.fn(),
    openLink: vi.fn(async () => undefined),
    pickFile: vi.fn(async () => null),
    legacyAdapters: vi.fn(() => []),
    environmentOptions: vi.fn(async () => [{ value: 'local', label: 'This computer' }]),
    install: vi.fn(async () => ({ status: 'canceled' as const })),
    confirmInstall: vi.fn(async () => undefined),
    checkUpdates: vi.fn(async () => undefined),
    prepareUpdate: vi.fn(async () => ({
      token: '00000000-0000-0000-0000-000000000000',
      id: 'example',
      name: 'Example',
      version: '1.0.0',
      installedVersion: '0.9.0',
      sourceDir: '/plugins/example',
    })),
    confirmUpdate: vi.fn(async () => undefined),
    remove: vi.fn(async () => undefined),
    reload: vi.fn(async () => undefined),
    setActiveProject: vi.fn(),
    projectOverrides: vi.fn(() => ({})),
    saveProjectOverrides: vi.fn(),
    onChanged: vi.fn(() => () => undefined),
    setVisible: vi.fn(),
    shutdown: vi.fn(async () => undefined),
    startAll: vi.fn(),
  }
}
