import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NotificationService } from '../notifications/notification-service'
import { PluginService } from './plugin-service'
import { fakeSafeStorage, MemoryState } from './plugin-test-support'

// The unshipped example plugin (plugins/example) installed from its folder
// and run as a real Node process by the real plugin host (spec rule 25,
// acceptance criterion 9 without the UI).
const exampleDir = resolve(import.meta.dirname, '../../../../plugins/example')

let root: string
let service: PluginService
let notifications: NotificationService

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'nekode-example-plugin-'))
  notifications = new NotificationService()
  service = new PluginService({
    state: new MemoryState(),
    userPluginsDir: join(root, 'plugins'),
    bundledDirectories: [],
    safeStorage: fakeSafeStorage,
    host: { name: 'NeKode', version: '9.9.9' },
    notifications,
    openExternal: async () => undefined,
    listWslDistributions: async () => [],
    pickFolder: async () => exampleDir,
    activeProjectId: 'p1',
    log: () => undefined,
  })
  service.startAll()
})

afterEach(async () => {
  await service.shutdown()
  rmSync(root, { recursive: true, force: true })
})

describe('example plugin', () => {
  it('installs disabled, runs every slot with host/exec, actions, a notification and project overrides', async () => {
    const preview = await service.install()
    if (preview.status !== 'confirm') throw new Error('no install preview')
    await service.confirmInstall(preview.token)
    expect(readdirSync(join(root, 'plugins', 'example')).sort()).toEqual([
      'index.cjs',
      'plugin.json',
    ])
    const listed = () => service.list().find((plugin) => plugin.id === 'example')
    expect(listed()).toMatchObject({
      status: 'disabled',
      source: 'user',
      projectScoped: true,
      slots: ['titleBar', 'rightPanel', 'leftNavigation', 'tab'],
    })
    expect(
      listed()
        ?.configSchema.map((field) => field.type)
        .sort(),
    ).toEqual(['boolean', 'boolean', 'choice', 'environment', 'number', 'secret', 'text'])

    await service.setEnabled('example', true)
    // host/exec ran the plugin's own Node with --version.
    await vi.waitFor(
      () => expect(listed()?.view?.sections[1].items[0].title).toMatch(/^Node v\d+/),
      { timeout: 10_000, interval: 50 },
    )
    expect(listed()).toMatchObject({ status: 'running', shown: true })
    expect(listed()?.view?.summary).toMatchObject({ text: 'Example 0', tone: 'ok' })

    await service.invokeAction('example', 'increment', 'value')
    await vi.waitFor(() => expect(listed()?.view?.summary?.text).toBe('Example 1'))
    // Host API 4: Reset sends notification/show.
    await service.invokeAction('example', 'reset', 'counter')
    await vi.waitFor(() =>
      expect(notifications.list().notifications).toMatchObject([
        { kind: 'success', title: 'Example', message: 'Counter reset to 0.' },
      ]),
    )
    await expect(service.invokeAction('example', 'fail', 'value')).rejects.toThrow(
      'Example failure: this action always fails.',
    )

    service.saveProjectOverrides('p1', 'example', {
      enabled: 'inherit',
      config: { greeting: 'Project greeting' },
    })
    await vi.waitFor(() =>
      expect(listed()?.view?.notice).toEqual({ text: 'Project greeting', tone: 'neutral' }),
    )
    service.saveProjectOverrides('p1', 'example', { enabled: 'off', config: {} })
    expect(listed()).toMatchObject({ shown: false, view: null, status: 'running' })
  }, 20_000)
})
