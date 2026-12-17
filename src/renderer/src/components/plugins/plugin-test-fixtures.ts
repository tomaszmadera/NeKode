import type { PluginInfo, PluginsApi } from '@shared/contracts/plugins-contract'
import { vi } from 'vitest'

export function pluginInfo(overrides: Partial<PluginInfo> = {}): PluginInfo {
  const info: PluginInfo = {
    id: 'docker',
    name: 'Docker',
    version: '1.0.0',
    description: 'Containers.',
    source: 'bundled',
    status: 'running',
    error: null,
    stderrTail: '',
    enabled: true,
    slots: ['titleBar', 'tab'],
    displaySlots: ['titleBar'],
    capabilities: [],
    configSchema: [],
    config: {},
    secretsSet: [],
    projectScoped: false,
    shown: true,
    projectEnablement: {},
    update: null,
    view: {
      summary: { text: 'Docker 1/2', tone: 'neutral' },
      notice: { text: '<b>not html</b>', tone: 'warning' },
      sections: [
        {
          id: 'project:app',
          title: 'app',
          actions: [{ id: 'stop-all', label: 'Stop all', icon: 'stop' }],
          items: [
            {
              id: 'c1',
              title: 'web',
              subtitle: 'nginx - Up',
              status: { label: 'running', tone: 'ok' },
              badges: [{ label: '8080', href: 'http://localhost:8080' }],
              actions: [{ id: 'stop', label: 'Stop', icon: 'stop' }],
            },
          ],
        },
      ],
    },
    ...overrides,
  }
  // Main shows a plugin's views when it is enabled, unless a project override says otherwise.
  return { ...info, shown: overrides.shown ?? info.enabled }
}

export function pluginsApi(overrides: Partial<PluginsApi> = {}): PluginsApi {
  return {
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
    ...overrides,
  }
}
