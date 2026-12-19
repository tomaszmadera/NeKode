import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { IPC_CHANNEL } from '@shared/ipc-contract'
import { AppError } from '@shared/ipc-error'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openDatabase } from '../../db/connection'
import { runMigrations } from '../../db/migrations'
import { AppStateService } from '../app-state-service'
import { NotificationService } from '../notifications/notification-service'
import { PluginService, type PluginStateStore } from './plugin-service'
import { PLUGINS_STATE_KEY, projectPluginsKey } from './plugin-settings'
import {
  type FakeChild,
  type FakeSpawner,
  fakeSafeStorage,
  fakeSpawner,
  MemoryState,
  manifest,
  writeManifest,
} from './plugin-test-support'

// Install, remove, reload (spec rules 25-26) and project overrides (rule 23)
// against temporary plugin directories.

/** Hooks that make one file operation of the service fail. */
const fsHooks = vi.hoisted(() => ({
  renameSync: null as null | ((from: string, to: string) => void),
  rmSync: null as null | ((path: string) => void),
}))

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return {
    ...actual,
    renameSync: (from: string, to: string) => {
      fsHooks.renameSync?.(String(from), String(to))
      actual.renameSync(from, to)
    },
    rmSync: (path: string, options?: Parameters<typeof actual.rmSync>[1]) => {
      fsHooks.rmSync?.(String(path))
      actual.rmSync(path, options)
    },
  }
})

function failWith(code: string): never {
  throw Object.assign(new Error(code), { code })
}

const SCOPED_SCHEMA = [
  { key: 'greeting', label: 'Greeting', type: 'text', projectOverridable: true, default: 'Hi' },
  { key: 'every', label: 'Every', type: 'number', min: 1, max: 60, default: 10 },
  { key: 'token', label: 'Token', type: 'secret', projectOverridable: true },
]

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await new Promise<void>((resolve) => process.nextTick(resolve))
}

let root: string
let userDir: string
let spawner: FakeSpawner
let state: MemoryState
let service: PluginService
let picked: string | null

function create(
  options: { activeProjectId?: string | null; state?: PluginStateStore } = {},
): PluginService {
  service = new PluginService({
    state: options.state ?? state,
    userPluginsDir: userDir,
    bundledDirectories: [join(root, 'bundled', 'sample')],
    safeStorage: fakeSafeStorage,
    host: { name: 'NeKode', version: '9.9.9' },
    notifications: new NotificationService(),
    openExternal: async () => undefined,
    listWslDistributions: async () => [],
    pickFolder: async () => picked,
    projectExists: (id) => id.startsWith('p'),
    activeProjectId: options.activeProjectId ?? null,
    platform: 'linux',
    spawn: spawner.spawn,
    killTree: spawner.killTree,
    log: () => undefined,
  })
  return service
}

/** Plugin processes started in `directory`, oldest first. */
function processesIn(directory: string): FakeChild[] {
  return spawner.children.filter((child) => child.options.cwd === directory)
}

function info(id: string) {
  return service.list().find((plugin) => plugin.id === id)
}

/** Answers `initialize` for every process that has not answered yet. */
async function initializeAll(): Promise<void> {
  await settle()
  for (const child of spawner.children)
    if (child.methods().length === 1 && child.exitCode === null)
      child.answer('initialize', { apiVersion: 1 })
  await settle()
}

/** Runs an operation that stops processes through the shutdown deadline and grace. */
async function withStops<T>(operation: Promise<T>): Promise<T> {
  await vi.advanceTimersByTimeAsync(5000)
  return operation
}

function storedState(): Record<string, Record<string, unknown>> {
  return JSON.parse(state.get(PLUGINS_STATE_KEY) ?? '{}')
}

function source(name: string, overrides: Record<string, unknown> = {}): string {
  const dir = join(root, 'source', name)
  writeManifest(dir, manifest({ id: name, name: `Plugin ${name}`, ...overrides }))
  writeFileSync(join(dir, 'index.cjs'), '// plugin')
  return dir
}

beforeEach(() => {
  vi.useFakeTimers()
  root = mkdtempSync(join(tmpdir(), 'nekode-plugin-user-'))
  userDir = join(root, 'user')
  writeManifest(join(root, 'bundled', 'sample'), manifest())
  spawner = fakeSpawner()
  state = new MemoryState()
  picked = null
  fsHooks.renameSync = null
  fsHooks.rmSync = null
})

afterEach(() => {
  vi.useRealTimers()
  rmSync(root, { recursive: true, force: true })
})

describe('install', () => {
  it('does nothing when the folder picker is canceled', async () => {
    create().startAll()
    expect(await service.install()).toEqual({ status: 'canceled' })
    expect(existsSync(userDir)).toBe(false)
  })

  it('rejects an invalid manifest with the field and copies nothing', async () => {
    create().startAll()
    picked = source('broken', { slots: [] })
    await expect(service.install()).rejects.toThrow(/slots must be a non-empty array/)
    picked = join(root, 'empty')
    mkdirSync(picked)
    await expect(service.install()).rejects.toThrow('The chosen folder has no plugin.json.')
    picked = source('future', { apiVersion: 6 })
    await expect(service.install()).rejects.toThrow(
      'Requires plugin API 6; NeKode supports 1, 2, 3, 4, 5',
    )
    expect(existsSync(userDir)).toBe(false)
  })

  it('rejects a folder inside the user plugins folder', async () => {
    writeManifest(join(userDir, 'inner'), manifest({ id: 'inner' }))
    create().startAll()
    picked = join(userDir, 'inner')
    await expect(service.install()).rejects.toThrow(/outside the NeKode plugins folder/)
  })

  it('previews, then copies to <userData>/plugins/<id> and lists the plugin disabled', async () => {
    create().startAll()
    await initializeAll()
    picked = source('example')
    const preview = await service.install()
    expect(preview).toMatchObject({
      status: 'confirm',
      id: 'example',
      name: 'Plugin example',
      version: '1.0.0',
      replaces: null,
      overridesBundled: false,
    })
    // Nothing is copied before the trust confirmation.
    expect(existsSync(join(userDir, 'example'))).toBe(false)
    if (preview.status !== 'confirm') throw new Error('no preview')
    await service.confirmInstall(preview.token)
    expect(readFileSync(join(userDir, 'example', 'index.cjs'), 'utf8')).toBe('// plugin')
    expect(info('example')).toMatchObject({ source: 'user', status: 'disabled', enabled: false })
    expect(storedState()['user:example']).toEqual({
      enabled: false,
      sourceDir: realpathSync(join(root, 'source', 'example')),
    })
    expect(processesIn(join(userDir, 'example'))).toHaveLength(0)
    // The token is single use.
    await expect(service.confirmInstall(preview.token)).rejects.toThrow(/no longer pending/)
    // Leftover staging directories are never listed.
    expect(service.list().map((plugin) => plugin.id)).toEqual(['sample', 'example'])
  })

  it('replaces an installed user plugin after stopping its process', async () => {
    writeManifest(join(userDir, 'example'), manifest({ id: 'example', version: '0.9.0' }))
    state.set(PLUGINS_STATE_KEY, JSON.stringify({ 'user:example': { enabled: true } }))
    create().startAll()
    await initializeAll()
    const old = processesIn(join(userDir, 'example'))[0]
    expect(info('example')?.status).toBe('running')
    picked = source('example', { version: '2.0.0' })
    const preview = await service.install()
    expect(preview).toMatchObject({ replaces: { name: 'Sample', version: '0.9.0' } })
    if (preview.status !== 'confirm') throw new Error('no preview')
    await withStops(service.confirmInstall(preview.token))
    expect(old.methods()).toContain('shutdown')
    expect(old.exitCode).not.toBeNull()
    expect(info('example')).toMatchObject({ version: '2.0.0', status: 'disabled' })
    expect(processesIn(join(userDir, 'example'))).toHaveLength(1)
  })

  it('installs a symlinked folder as a real copy of its target', async () => {
    create().startAll()
    const real = source('example')
    picked = join(root, 'link')
    symlinkSync(real, picked, 'dir')
    const preview = await service.install()
    expect(preview).toMatchObject({ status: 'confirm', id: 'example' })
    if (preview.status !== 'confirm') throw new Error('no preview')
    await service.confirmInstall(preview.token)
    const installed = join(userDir, 'example')
    expect(lstatSync(installed).isSymbolicLink()).toBe(false)
    expect(lstatSync(installed).isDirectory()).toBe(true)
    expect(readFileSync(join(installed, 'index.cjs'), 'utf8')).toBe('// plugin')
    expect(info('example')).toMatchObject({ source: 'user', status: 'disabled' })
  })

  it('rejects a symlink that points into the user plugins folder', async () => {
    writeManifest(join(userDir, 'inner'), manifest({ id: 'inner' }))
    create().startAll()
    picked = join(root, 'link')
    symlinkSync(join(userDir, 'inner'), picked, 'dir')
    await expect(service.install()).rejects.toThrow(/outside the NeKode plugins folder/)
  })

  it('never deletes another folder named like the plugin id', async () => {
    // A hand-placed folder with another id, and an invalid one.
    writeManifest(join(userDir, 'example'), manifest({ id: 'other' }))
    mkdirSync(join(userDir, 'broken'), { recursive: true })
    writeFileSync(join(userDir, 'broken', 'plugin.json'), '{')
    create().startAll()
    picked = source('example')
    await expect(service.install()).rejects.toThrow(
      'A folder named "example" already exists in the NeKode plugins folder. Move or remove it first.',
    )
    picked = source('broken')
    await expect(service.install()).rejects.toThrow(/folder named "broken" already exists/)
    expect(JSON.parse(readFileSync(join(userDir, 'example', 'plugin.json'), 'utf8')).id).toBe(
      'other',
    )
    expect(readFileSync(join(userDir, 'broken', 'plugin.json'), 'utf8')).toBe('{')
  })

  it('checks the target again on confirmation and keeps a folder placed after the preview', async () => {
    create().startAll()
    picked = source('example')
    const preview = await service.install()
    if (preview.status !== 'confirm') throw new Error('no preview')
    mkdirSync(join(userDir, 'example'), { recursive: true })
    writeFileSync(join(userDir, 'example', 'notes.txt'), 'mine')
    await expect(service.confirmInstall(preview.token)).rejects.toThrow(/already exists/)
    expect(readFileSync(join(userDir, 'example', 'notes.txt'), 'utf8')).toBe('mine')
  })

  it('keeps settings saved while the replaced plugin stops', async () => {
    writeManifest(join(userDir, 'example'), manifest({ id: 'example', version: '0.9.0' }))
    state.set(PLUGINS_STATE_KEY, JSON.stringify({ 'user:example': { enabled: true } }))
    create().startAll()
    await initializeAll()
    picked = source('example', { version: '2.0.0' })
    const preview = await service.install()
    if (preview.status !== 'confirm') throw new Error('no preview')
    const installing = service.confirmInstall(preview.token)
    // confirmInstall now waits for the old process to stop.
    await settle()
    service.saveSlots('sample', ['tab'])
    await withStops(installing)
    expect(storedState().sample).toEqual({ slots: ['tab'] })
    expect(storedState()['user:example']).toEqual({
      enabled: false,
      sourceDir: realpathSync(join(root, 'source', 'example')),
    })
  })

  it('resets the project overrides of a replaced plugin so the new code stays stopped', async () => {
    const scoped = { projectScoped: true, configSchema: SCOPED_SCHEMA }
    writeManifest(
      join(userDir, 'example'),
      manifest({ id: 'example', version: '0.9.0', ...scoped }),
    )
    state.set(PLUGINS_STATE_KEY, JSON.stringify({ 'user:example': { enabled: false } }))
    state.set(
      projectPluginsKey('p1'),
      JSON.stringify({ 'user:example': { enabled: 'on' }, sample: { enabled: 'off' } }),
    )
    state.set(
      projectPluginsKey('p2'),
      JSON.stringify({ 'user:example': { enabled: 'on', config: { greeting: 'P2' } } }),
    )
    create({ activeProjectId: 'p1' }).startAll()
    await initializeAll()
    expect(info('example')?.status).toBe('running')
    picked = source('example', { version: '2.0.0', ...scoped })
    const preview = await service.install()
    if (preview.status !== 'confirm') throw new Error('no preview')
    await withStops(service.confirmInstall(preview.token))
    await initializeAll()
    // Project `On` no longer starts the new code in the active project (rule 25).
    expect(processesIn(join(userDir, 'example'))).toHaveLength(1)
    expect(info('example')).toMatchObject({ version: '2.0.0', status: 'disabled' })
    expect(JSON.parse(state.get(projectPluginsKey('p1')) ?? '')).toEqual({
      sample: { enabled: 'off' },
    })
    expect(state.get(projectPluginsKey('p2'))).toBeNull()
  })

  it('restores the replaced plugin when the new folder cannot be moved in', async () => {
    writeManifest(join(userDir, 'example'), manifest({ id: 'example', version: '0.9.0' }))
    state.set(PLUGINS_STATE_KEY, JSON.stringify({ 'user:example': { enabled: true } }))
    state.set(projectPluginsKey('p1'), JSON.stringify({ 'user:example': { enabled: 'off' } }))
    create().startAll()
    await initializeAll()
    picked = source('example', { version: '2.0.0' })
    const preview = await service.install()
    if (preview.status !== 'confirm') throw new Error('no preview')
    fsHooks.renameSync = (from) => {
      if (from.includes('.install-')) failWith('EPERM')
    }
    const failed = expect(service.confirmInstall(preview.token)).rejects.toThrow(
      'Cannot move the new version into place: EPERM',
    )
    await vi.advanceTimersByTimeAsync(5000)
    await failed
    fsHooks.renameSync = null
    // The old folder is back; no staging or backup folder remains.
    expect(readdirSync(userDir)).toEqual(['example'])
    expect(JSON.parse(readFileSync(join(userDir, 'example', 'plugin.json'), 'utf8')).version).toBe(
      '0.9.0',
    )
    expect(storedState()['user:example']).toEqual({ enabled: true })
    expect(JSON.parse(state.get(projectPluginsKey('p1')) ?? '')).toEqual({
      'user:example': { enabled: 'off' },
    })
    // The stopped plugin starts again instead of showing Starting forever.
    await initializeAll()
    expect(processesIn(join(userDir, 'example'))).toHaveLength(2)
    expect(info('example')).toMatchObject({ version: '0.9.0', status: 'running' })
  })

  it('names the failed step when the old version cannot be moved aside', async () => {
    writeManifest(join(userDir, 'example'), manifest({ id: 'example', version: '0.9.0' }))
    state.set(PLUGINS_STATE_KEY, JSON.stringify({ 'user:example': { enabled: true } }))
    create().startAll()
    await initializeAll()
    picked = source('example', { version: '2.0.0' })
    const preview = await service.install()
    if (preview.status !== 'confirm') throw new Error('no preview')
    fsHooks.renameSync = (from) => {
      if (from === join(userDir, 'example')) failWith('EBUSY')
    }
    const failed = expect(service.confirmInstall(preview.token)).rejects.toThrow(
      'Cannot move the old version aside: EBUSY',
    )
    await vi.advanceTimersByTimeAsync(5000)
    await failed
    fsHooks.renameSync = null
    expect(readdirSync(userDir)).toEqual(['example'])
    expect(storedState()['user:example']).toEqual({ enabled: true })
    await initializeAll()
    expect(info('example')).toMatchObject({ version: '0.9.0', status: 'running' })
  })

  it('keeps relative symlinks inside the copied plugin relative', async () => {
    create().startAll()
    picked = source('example')
    symlinkSync('index.cjs', join(picked, 'entry.cjs'))
    const preview = await service.install()
    if (preview.status !== 'confirm') throw new Error('no preview')
    await service.confirmInstall(preview.token)
    expect(readlinkSync(join(userDir, 'example', 'entry.cjs'))).toBe('index.cjs')
  })

  it('overrides a bundled plugin; removing it brings the bundled one back with its settings', async () => {
    state.set(PLUGINS_STATE_KEY, JSON.stringify({ sample: { enabled: true, slots: ['tab'] } }))
    create().startAll()
    await initializeAll()
    const bundled = processesIn(join(root, 'bundled', 'sample'))[0]
    picked = source('sample', { name: 'My sample' })
    const preview = await service.install()
    expect(preview).toMatchObject({ overridesBundled: true, replaces: null })
    if (preview.status !== 'confirm') throw new Error('no preview')
    await withStops(service.confirmInstall(preview.token))
    // The bundled process stopped; the user plugin is listed in its place, disabled.
    expect(bundled.exitCode).not.toBeNull()
    expect(service.list().filter((plugin) => plugin.id === 'sample')).toHaveLength(1)
    expect(info('sample')).toMatchObject({
      name: 'My sample',
      source: 'overridesBundled',
      status: 'disabled',
    })

    await service.remove('sample')
    expect(existsSync(join(userDir, 'sample'))).toBe(false)
    expect(storedState()['user:sample']).toBeUndefined()
    expect(info('sample')).toMatchObject({
      name: 'Sample',
      source: 'bundled',
      displaySlots: ['tab'],
    })
    await initializeAll()
    expect(info('sample')?.status).toBe('running')
    expect(processesIn(join(root, 'bundled', 'sample'))).toHaveLength(2)
  })
})

describe('local updates', () => {
  it('records the source folder and checks only plugin.json version', async () => {
    create().startAll()
    picked = source('example')
    const preview = await service.install()
    if (preview.status !== 'confirm') throw new Error('no preview')
    await service.confirmInstall(preview.token)
    const sourceDir = realpathSync(picked)
    expect(info('example')?.update).toEqual({
      status: 'up-to-date',
      sourceDir,
      sourceVersion: '1.0.0',
    })

    // File content changes without a version bump must not look like an update.
    writeFileSync(join(picked, 'index.cjs'), '// changed content')
    expect(info('example')?.update).toEqual({
      status: 'up-to-date',
      sourceDir,
      sourceVersion: '1.0.0',
    })

    writeManifest(picked, manifest({ id: 'example', name: 'Plugin example', version: '1.1.0' }))
    const changed = vi.fn()
    service.onChanged(changed)
    await service.checkUpdates()
    expect(info('example')?.update).toEqual({
      status: 'available',
      sourceDir,
      sourceVersion: '1.1.0',
    })
    expect(changed).toHaveBeenCalled()
  })

  it('reports unrecorded, missing, invalid, wrong-id and older sources without changing the plugin', async () => {
    writeManifest(join(userDir, 'legacy'), manifest({ id: 'legacy' }))
    create().startAll()
    expect(info('legacy')?.update).toEqual({ status: 'not-recorded' })

    const installed = manifest({ id: 'example', version: '2.0.0' })
    writeManifest(join(userDir, 'example'), installed)
    state.set(
      PLUGINS_STATE_KEY,
      JSON.stringify({
        'user:legacy': { enabled: false },
        'user:example': { enabled: false, sourceDir: join(root, 'missing') },
      }),
    )
    await service.reload()
    expect(info('example')?.update).toEqual({
      status: 'source-missing',
      sourceDir: join(root, 'missing'),
    })

    const sourceDir = join(root, 'source', 'example')
    mkdirSync(sourceDir, { recursive: true })
    writeFileSync(join(sourceDir, 'plugin.json'), '{')
    state.set(PLUGINS_STATE_KEY, JSON.stringify({ 'user:example': { enabled: false, sourceDir } }))
    await service.checkUpdates()
    expect(info('example')?.update).toMatchObject({
      status: 'source-invalid',
      sourceDir,
      error: expect.stringContaining('Invalid plugin.json'),
    })

    source('example', { id: 'other', version: '3.0.0' })
    await service.checkUpdates()
    expect(info('example')?.update).toEqual({
      status: 'source-invalid',
      sourceDir,
      sourceVersion: '3.0.0',
      error: 'Source plugin id is "other", expected "example".',
    })

    source('example', { version: '1.9.0' })
    await service.checkUpdates()
    expect(info('example')?.update).toEqual({
      status: 'source-older',
      sourceDir,
      sourceVersion: '1.9.0',
    })
    expect(info('example')?.version).toBe('2.0.0')
  })

  it('previews and confirms an update, preserving settings, overrides and enablement', async () => {
    const scoped = { projectScoped: true, configSchema: SCOPED_SCHEMA }
    const sourceDir = realpathSync(source('example', { version: '1.1.0', ...scoped }))
    writeFileSync(join(sourceDir, 'index.cjs'), '// updated plugin')
    const installedDir = join(userDir, 'example')
    writeManifest(installedDir, manifest({ id: 'example', version: '1.0.0', ...scoped }))
    writeFileSync(join(installedDir, 'index.cjs'), '// old plugin')
    state.set(
      PLUGINS_STATE_KEY,
      JSON.stringify({
        'user:example': {
          enabled: true,
          slots: ['tab'],
          config: { greeting: 'Old', token: 'encrypted:secret' },
          sourceDir,
        },
      }),
    )
    state.set(projectPluginsKey('p1'), JSON.stringify({ 'user:example': { enabled: 'off' } }))
    create().startAll()
    await initializeAll()
    const old = processesIn(installedDir)[0]
    expect(info('example')).toMatchObject({ version: '1.0.0', status: 'running' })

    const preview = await service.prepareUpdate('example')
    expect(preview).toMatchObject({
      id: 'example',
      name: 'Plugin example',
      version: '1.1.0',
      installedVersion: '1.0.0',
      sourceDir,
    })
    expect(readFileSync(join(userDir, 'example', 'index.cjs'), 'utf8')).toBe('// old plugin')

    await withStops(service.confirmUpdate(preview.token))
    expect(old.methods()).toContain('shutdown')
    expect(old.exitCode).not.toBeNull()
    expect(readFileSync(join(userDir, 'example', 'index.cjs'), 'utf8')).toBe('// updated plugin')
    expect(storedState()['user:example']).toEqual({
      enabled: true,
      slots: ['tab'],
      config: { greeting: 'Old', token: 'encrypted:secret' },
      sourceDir,
    })
    expect(JSON.parse(state.get(projectPluginsKey('p1')) ?? '')).toEqual({
      'user:example': { enabled: 'off' },
    })
    expect(info('example')).toMatchObject({
      version: '1.1.0',
      enabled: true,
      update: { status: 'up-to-date', sourceDir, sourceVersion: '1.1.0' },
    })
    await initializeAll()
    expect(info('example')?.status).toBe('running')
    expect(processesIn(installedDir)).toHaveLength(2)
    await expect(service.confirmUpdate(preview.token)).rejects.toThrow(/no longer pending/)
  })

  it('rejects a source changed after the update preview without touching the installed plugin', async () => {
    const sourceDir = source('example', { version: '1.1.0' })
    writeManifest(join(userDir, 'example'), manifest({ id: 'example', version: '1.0.0' }))
    state.set(
      PLUGINS_STATE_KEY,
      JSON.stringify({ 'user:example': { enabled: false, sourceDir: realpathSync(sourceDir) } }),
    )
    create().startAll()
    const preview = await service.prepareUpdate('example')
    writeManifest(sourceDir, manifest({ id: 'example', version: '1.2.0' }))
    await expect(service.confirmUpdate(preview.token)).rejects.toThrow(
      'The plugin source changed after the update preview. Check for updates again.',
    )
    expect(info('example')?.version).toBe('1.0.0')
    expect(storedState()['user:example']).toEqual({
      enabled: false,
      sourceDir: realpathSync(sourceDir),
    })
  })

  it('reports a source removed or invalidated after the preview as a conflict', async () => {
    const sourceDir = realpathSync(source('example', { version: '1.1.0' }))
    writeManifest(join(userDir, 'example'), manifest({ id: 'example', version: '1.0.0' }))
    state.set(PLUGINS_STATE_KEY, JSON.stringify({ 'user:example': { enabled: false, sourceDir } }))
    create().startAll()

    const missing = await service.prepareUpdate('example')
    rmSync(join(sourceDir, 'plugin.json'))
    await expect(service.confirmUpdate(missing.token)).rejects.toMatchObject({
      code: 'conflict',
      message: expect.stringContaining('Check for updates again'),
    })
    expect(info('example')?.version).toBe('1.0.0')

    writeManifest(sourceDir, manifest({ id: 'example', version: '1.1.0' }))
    const invalid = await service.prepareUpdate('example')
    writeFileSync(join(sourceDir, 'plugin.json'), '{')
    await expect(service.confirmUpdate(invalid.token)).rejects.toMatchObject({
      code: 'conflict',
      message: expect.stringContaining('Check for updates again'),
    })
    expect(info('example')?.version).toBe('1.0.0')
    expect(storedState()['user:example']).toEqual({ enabled: false, sourceDir })
  })

  it('restores the previous plugin, settings and project override after a failed update copy', async () => {
    const sourceDir = realpathSync(source('example', { version: '1.1.0' }))
    const installedDir = join(userDir, 'example')
    writeManifest(installedDir, manifest({ id: 'example', version: '1.0.0' }))
    writeFileSync(join(installedDir, 'index.cjs'), '// old plugin')
    state.set(PLUGINS_STATE_KEY, JSON.stringify({ 'user:example': { enabled: true, sourceDir } }))
    state.set(projectPluginsKey('p1'), JSON.stringify({ 'user:example': { enabled: 'on' } }))
    create().startAll()
    await initializeAll()
    const preview = await service.prepareUpdate('example')
    fsHooks.renameSync = (from) => {
      if (from.includes('.install-')) failWith('EPERM')
    }
    const failed = expect(service.confirmUpdate(preview.token)).rejects.toThrow(
      'Cannot move the new version into place: EPERM',
    )
    await vi.advanceTimersByTimeAsync(5000)
    await failed
    fsHooks.renameSync = null
    expect(readdirSync(userDir)).toEqual(['example'])
    expect(readFileSync(join(installedDir, 'index.cjs'), 'utf8')).toBe('// old plugin')
    expect(storedState()['user:example']).toEqual({ enabled: true, sourceDir })
    expect(JSON.parse(state.get(projectPluginsKey('p1')) ?? '')).toEqual({
      'user:example': { enabled: 'on' },
    })
    await initializeAll()
    expect(info('example')).toMatchObject({ version: '1.0.0', status: 'running' })
  })

  it('rejects updates without a recorded source, for bundled plugins and when no newer version exists', async () => {
    create().startAll()
    await expect(service.prepareUpdate('sample')).rejects.toThrow(
      'Bundled plugins cannot be updated from a local source.',
    )
    writeManifest(join(userDir, 'example'), manifest({ id: 'example', version: '1.0.0' }))
    state.set(PLUGINS_STATE_KEY, JSON.stringify({ 'user:example': { enabled: false } }))
    await service.reload()
    await expect(service.prepareUpdate('example')).rejects.toThrow(/no recorded source folder/)
    const sourceDir = realpathSync(source('example', { version: '1.0.0' }))
    state.set(PLUGINS_STATE_KEY, JSON.stringify({ 'user:example': { enabled: false, sourceDir } }))
    await expect(service.prepareUpdate('example')).rejects.toThrow(/No newer version is available/)
  })
})

describe('remove', () => {
  it('stops the process and deletes the directory, settings and project overrides', async () => {
    writeManifest(
      join(userDir, 'scoped'),
      manifest({ id: 'scoped', projectScoped: true, configSchema: SCOPED_SCHEMA }),
    )
    state.set(
      PLUGINS_STATE_KEY,
      JSON.stringify({ 'user:scoped': { enabled: true }, sample: { enabled: true } }),
    )
    state.set(
      projectPluginsKey('p1'),
      JSON.stringify({ 'user:scoped': { enabled: 'off' }, sample: { enabled: 'on' } }),
    )
    state.set(projectPluginsKey('p2'), JSON.stringify({ 'user:scoped': { enabled: 'on' } }))
    create().startAll()
    await initializeAll()
    const child = processesIn(join(userDir, 'scoped'))[0]
    await withStops(service.remove('scoped'))
    expect(child.exitCode).not.toBeNull()
    expect(existsSync(join(userDir, 'scoped'))).toBe(false)
    expect(storedState()).toEqual({ sample: { enabled: true } })
    expect(JSON.parse(state.get(projectPluginsKey('p1')) ?? '')).toEqual({
      sample: { enabled: 'on' },
    })
    expect(state.get(projectPluginsKey('p2'))).toBeNull()
    expect(info('scoped')).toBeUndefined()
  })

  it('keeps settings that other plugins saved while the removed plugin stopped', async () => {
    writeManifest(
      join(root, 'bundled', 'sample'),
      manifest({ projectScoped: true, configSchema: SCOPED_SCHEMA }),
    )
    writeManifest(
      join(userDir, 'scoped'),
      manifest({ id: 'scoped', projectScoped: true, configSchema: SCOPED_SCHEMA }),
    )
    state.set(PLUGINS_STATE_KEY, JSON.stringify({ 'user:scoped': { enabled: true } }))
    state.set(projectPluginsKey('p1'), JSON.stringify({ 'user:scoped': { enabled: 'off' } }))
    create().startAll()
    await initializeAll()
    const removing = service.remove('scoped')
    // remove now waits for the process to stop.
    await settle()
    service.saveSlots('sample', ['tab'])
    service.saveProjectOverrides('p1', 'sample', { enabled: 'off', config: {} })
    service.saveProjectOverrides('p2', 'sample', { enabled: 'on', config: {} })
    await withStops(removing)
    expect(storedState()).toEqual({ sample: { slots: ['tab'] } })
    expect(JSON.parse(state.get(projectPluginsKey('p1')) ?? '')).toEqual({
      sample: { enabled: 'off', config: {} },
    })
    expect(JSON.parse(state.get(projectPluginsKey('p2')) ?? '')).toEqual({
      sample: { enabled: 'on', config: {} },
    })
  })

  it('keeps the plugin and its settings and starts it again when its folder cannot be moved aside', async () => {
    writeManifest(
      join(userDir, 'mine'),
      manifest({ id: 'mine', projectScoped: true, configSchema: SCOPED_SCHEMA }),
    )
    writeFileSync(join(userDir, 'mine', 'index.cjs'), '// plugin')
    state.set(PLUGINS_STATE_KEY, JSON.stringify({ 'user:mine': { enabled: true } }))
    state.set(projectPluginsKey('p1'), JSON.stringify({ 'user:mine': { enabled: 'off' } }))
    create().startAll()
    await initializeAll()
    const removed: string[] = []
    fsHooks.renameSync = (from) => {
      if (from === join(userDir, 'mine')) failWith('EBUSY')
    }
    fsHooks.rmSync = (path) => {
      removed.push(path)
    }
    const failed = expect(service.remove('mine')).rejects.toThrow(
      'Cannot delete the plugin folder: EBUSY',
    )
    await vi.advanceTimersByTimeAsync(5000)
    await failed
    fsHooks.renameSync = null
    fsHooks.rmSync = null
    // Nothing of the plugin was deleted.
    expect(removed).toEqual([])
    expect(readdirSync(join(userDir, 'mine')).sort()).toEqual(['index.cjs', 'plugin.json'])
    expect(storedState()['user:mine']).toEqual({ enabled: true })
    expect(JSON.parse(state.get(projectPluginsKey('p1')) ?? '')).toEqual({
      'user:mine': { enabled: 'off' },
    })
    await initializeAll()
    expect(processesIn(join(userDir, 'mine'))).toHaveLength(2)
    expect(info('mine')?.status).toBe('running')
  })

  it('removes the plugin and its settings when the moved folder cannot be deleted', async () => {
    writeManifest(
      join(userDir, 'mine'),
      manifest({ id: 'mine', projectScoped: true, configSchema: SCOPED_SCHEMA }),
    )
    state.set(
      PLUGINS_STATE_KEY,
      JSON.stringify({ 'user:mine': { enabled: true }, sample: { enabled: true } }),
    )
    state.set(projectPluginsKey('p1'), JSON.stringify({ 'user:mine': { enabled: 'off' } }))
    create().startAll()
    await initializeAll()
    fsHooks.rmSync = (path) => {
      if (path.includes('.remove-')) failWith('EBUSY')
    }
    await withStops(service.remove('mine'))
    fsHooks.rmSync = null
    // The leftover dot folder is never discovered.
    const left = readdirSync(userDir)
    expect(left).toHaveLength(1)
    expect(left[0]).toMatch(/^\.remove-/)
    expect(info('mine')).toBeUndefined()
    expect(storedState()).toEqual({ sample: { enabled: true } })
    expect(state.get(projectPluginsKey('p1'))).toBeNull()
    await withStops(service.reload())
    expect(info('mine')).toBeUndefined()
  })

  it('refuses bundled plugins and unknown ids', async () => {
    create().startAll()
    await expect(service.remove('sample')).rejects.toThrow('Only user plugins can be removed.')
    await expect(service.remove('nothing')).rejects.toThrow('Plugin not found.')
    expect(existsSync(join(root, 'bundled', 'sample', 'plugin.json'))).toBe(true)
  })

  it('removes a user plugin whose manifest is invalid', async () => {
    mkdirSync(join(userDir, 'bad'), { recursive: true })
    writeFileSync(join(userDir, 'bad', 'plugin.json'), '{')
    create().startAll()
    expect(info('user:bad')?.status).toBe('invalid')
    await service.remove('user:bad')
    expect(existsSync(join(userDir, 'bad'))).toBe(false)
    expect(info('user:bad')).toBeUndefined()
  })
})

describe('reload', () => {
  it('keeps unchanged plugins, stops vanished ones and starts new enabled ones', async () => {
    writeManifest(join(userDir, 'gone'), manifest({ id: 'gone' }))
    state.set(
      PLUGINS_STATE_KEY,
      JSON.stringify({
        sample: { enabled: true },
        'user:gone': { enabled: true },
        'user:fresh': { enabled: true },
      }),
    )
    create().startAll()
    await initializeAll()
    const sample = processesIn(join(root, 'bundled', 'sample'))[0]
    const gone = processesIn(join(userDir, 'gone'))[0]
    rmSync(join(userDir, 'gone'), { recursive: true })
    writeManifest(join(userDir, 'fresh'), manifest({ id: 'fresh' }))
    writeManifest(join(userDir, 'off'), manifest({ id: 'off' }))
    await withStops(service.reload())
    await initializeAll()
    expect(gone.exitCode).not.toBeNull()
    expect(sample.exitCode).toBeNull()
    expect(processesIn(join(root, 'bundled', 'sample'))).toHaveLength(1)
    expect(info('fresh')?.status).toBe('running')
    expect(info('off')?.status).toBe('disabled')
    expect(info('gone')).toBeUndefined()
  })

  it('restarts a plugin whose manifest changed', async () => {
    state.set(PLUGINS_STATE_KEY, JSON.stringify({ sample: { enabled: true } }))
    create().startAll()
    await initializeAll()
    const old = processesIn(join(root, 'bundled', 'sample'))[0]
    writeManifest(join(root, 'bundled', 'sample'), manifest({ version: '1.1.0' }))
    await withStops(service.reload())
    await initializeAll()
    expect(old.exitCode).not.toBeNull()
    expect(info('sample')).toMatchObject({ version: '1.1.0', status: 'running' })
  })
})

describe('plugin settings write failures', () => {
  it.each([
    { operation: 'replace', statement: 'DELETE', failingKey: projectPluginsKey('p2') },
    { operation: 'remove', statement: 'UPDATE', failingKey: PLUGINS_STATE_KEY },
    { operation: 'remove', statement: 'DELETE', failingKey: projectPluginsKey('p2') },
  ])('restores the plugin after $operation fails to write $failingKey', async (scenario) => {
    // Exercise real SQLite transaction semantics without a file database or WAL.
    const db = openDatabase(':memory:')
    try {
      runMigrations(db)
      const sqliteState = new AppStateService({ db })
      const settings = { projectScoped: true, configSchema: SCOPED_SCHEMA }
      const directory = join(userDir, 'mine')
      writeManifest(directory, manifest({ id: 'mine', version: '1.0.0', ...settings }))
      const rows = [
        [PLUGINS_STATE_KEY, JSON.stringify({ 'user:mine': { enabled: true } })],
        [
          projectPluginsKey('p1'),
          JSON.stringify({ 'user:mine': { enabled: 'on' }, sample: { enabled: 'off' } }),
        ],
        [projectPluginsKey('p2'), JSON.stringify({ 'user:mine': { enabled: 'off' } })],
      ] as const
      for (const [key, value] of rows) sqliteState.set(key, value)
      create({ state: sqliteState }).startAll()
      await initializeAll()
      expect(info('mine')?.status).toBe('running')

      db.exec(`
        CREATE TRIGGER reject_plugin_settings_write BEFORE ${scenario.statement} ON app_state
        WHEN OLD.key = '${scenario.failingKey}'
        BEGIN SELECT RAISE(ABORT, 'plugin settings write failed'); END;
      `)
      let operation: Promise<void>
      if (scenario.operation === 'replace') {
        picked = source('mine', { version: '2.0.0', ...settings })
        const preview = await service.install()
        if (preview.status !== 'confirm') throw new Error('no preview')
        operation = service.confirmInstall(preview.token)
      } else {
        operation = service.remove('mine')
      }
      const result = operation.catch((error: unknown) => error)
      await vi.advanceTimersByTimeAsync(5000)
      const error = await result
      expect.soft(error).toBeInstanceOf(AppError)
      expect.soft(error).toMatchObject({
        code: 'io',
        channel:
          scenario.operation === 'replace'
            ? IPC_CHANNEL.pluginsConfirmInstall
            : IPC_CHANNEL.pluginsRemove,
        message: expect.stringContaining('SQLITE_CONSTRAINT_TRIGGER'),
      })

      expect.soft(readdirSync(userDir)).toEqual(['mine'])
      for (const [key, value] of rows) expect.soft(sqliteState.get(key), key).toBe(value)
      await initializeAll()
      expect(info('mine')).toMatchObject({ version: '1.0.0', enabled: true, status: 'running' })
    } finally {
      db.close()
    }
  })
})

describe('project overrides', () => {
  function scopedBundled(): void {
    writeManifest(
      join(root, 'bundled', 'sample'),
      manifest({ projectScoped: true, configSchema: SCOPED_SCHEMA }),
    )
  }

  it('merges overridable fields into the effective config and sends config/changed on switch', async () => {
    scopedBundled()
    state.set(PLUGINS_STATE_KEY, JSON.stringify({ sample: { enabled: true } }))
    state.set(projectPluginsKey('p1'), JSON.stringify({ sample: { config: { greeting: 'P1' } } }))
    create({ activeProjectId: 'p1' }).startAll()
    await settle()
    const child = processesIn(join(root, 'bundled', 'sample'))[0]
    expect(child.received[0]).toMatchObject({ params: { config: { greeting: 'P1', every: 10 } } })
    child.answer('initialize', { apiVersion: 1 })
    await settle()
    service.setActiveProject('p2')
    await settle()
    expect(child.received.at(-1)).toMatchObject({
      method: 'config/changed',
      params: { config: { greeting: 'Hi', every: 10 } },
    })
    // A switch that leaves the effective config unchanged sends nothing.
    const count = child.received.length
    service.setActiveProject('p3')
    await settle()
    expect(child.received).toHaveLength(count)
  })

  it('Off hides views for the active project while the process keeps running', async () => {
    scopedBundled()
    state.set(PLUGINS_STATE_KEY, JSON.stringify({ sample: { enabled: true } }))
    create({ activeProjectId: 'p1' }).startAll()
    await initializeAll()
    const child = processesIn(join(root, 'bundled', 'sample'))[0]
    child.send({ method: 'view/update', params: { view: { sections: [] } } })
    await settle()
    expect(info('sample')).toMatchObject({ shown: true, view: { sections: [] } })
    service.saveProjectOverrides('p1', 'sample', { enabled: 'off', config: {} })
    expect(info('sample')).toMatchObject({ shown: false, view: null, status: 'running' })
    expect(child.exitCode).toBeNull()
    expect(JSON.parse(state.get(projectPluginsKey('p1')) ?? '')).toEqual({
      sample: { enabled: 'off', config: {} },
    })
    service.setActiveProject('p2')
    expect(info('sample')).toMatchObject({ shown: true, view: { sections: [] } })
  })

  it('On runs a globally disabled plugin while its project is active', async () => {
    scopedBundled()
    state.set(PLUGINS_STATE_KEY, JSON.stringify({ sample: { enabled: false } }))
    create({ activeProjectId: 'p2' }).startAll()
    await settle()
    expect(spawner.children).toHaveLength(0)
    service.saveProjectOverrides('p1', 'sample', { enabled: 'on', config: {} })
    await settle()
    expect(spawner.children).toHaveLength(0)
    service.setActiveProject('p1')
    await initializeAll()
    expect(info('sample')).toMatchObject({ enabled: false, shown: true, status: 'running' })
    service.setActiveProject('p2')
    await vi.advanceTimersByTimeAsync(5000)
    expect(processesIn(join(root, 'bundled', 'sample'))[0].exitCode).not.toBeNull()
    expect(info('sample')).toMatchObject({ shown: false, status: 'disabled' })
  })

  it('applies a null report at app start: no project is selected', async () => {
    scopedBundled()
    state.set(PLUGINS_STATE_KEY, JSON.stringify({ sample: { enabled: false } }))
    state.set(projectPluginsKey('p1'), JSON.stringify({ sample: { enabled: 'on' } }))
    create({ activeProjectId: 'p1' }).startAll()
    await initializeAll()
    const child = processesIn(join(root, 'bundled', 'sample'))[0]
    // The renderer reports once hydration settled; a failed hydration selects nothing.
    service.setActiveProject(null)
    await vi.advanceTimersByTimeAsync(5000)
    expect(child.exitCode).not.toBeNull()
    expect(info('sample')?.status).toBe('disabled')
  })

  it("lists every project's On and Off override for the renderer's plugin tabs", async () => {
    scopedBundled()
    writeManifest(join(userDir, 'plain'), manifest({ id: 'plain' }))
    state.set(projectPluginsKey('p1'), JSON.stringify({ sample: { enabled: 'on' } }))
    state.set(
      projectPluginsKey('p2'),
      JSON.stringify({ sample: { enabled: 'off' }, 'user:plain': { enabled: 'on' } }),
    )
    state.set(
      projectPluginsKey('p3'),
      JSON.stringify({ sample: { enabled: 'inherit', config: { greeting: 'P3' } } }),
    )
    // A corrupt value hides the plugin's views in its project like Off; a project On does not apply.
    state.set(projectPluginsKey('p4'), '[')
    create().startAll()
    expect(info('sample')?.projectEnablement).toEqual({ p1: 'on', p2: 'off', p4: 'off' })
    // Plugins that are not projectScoped have no overrides.
    expect(info('plain')?.projectEnablement).toEqual({})
  })

  it('validates overrides: only overridable fields, encrypted secrets, cleared keys inherit', async () => {
    scopedBundled()
    create().startAll()
    expect(() =>
      service.saveProjectOverrides('p1', 'sample', { enabled: 'inherit', config: { every: 5 } }),
    ).toThrow('Unknown plugin setting "every".')
    expect(() =>
      service.saveProjectOverrides('x1', 'sample', { enabled: 'on', config: {} }),
    ).toThrow('Project not found.')
    service.saveProjectOverrides('p1', 'sample', {
      enabled: 'inherit',
      config: { greeting: 'Yo', token: 'secret' },
    })
    const stored = JSON.parse(state.get(projectPluginsKey('p1')) ?? '')
    expect(stored.sample.config.token).toMatch(/^encrypted:/)
    expect(service.projectOverrides('p1')).toEqual({
      sample: { enabled: 'inherit', config: { greeting: 'Yo' }, secretsSet: ['token'] },
    })
    // Clearing every override and inheriting enablement removes the project key.
    service.saveProjectOverrides('p1', 'sample', {
      enabled: 'inherit',
      config: { greeting: null, token: null },
    })
    expect(state.get(projectPluginsKey('p1'))).toBeNull()
  })

  it('keys user plugin overrides as user:<id> and ignores plugins that are not projectScoped', async () => {
    writeManifest(
      join(userDir, 'mine'),
      manifest({ id: 'mine', projectScoped: true, configSchema: SCOPED_SCHEMA }),
    )
    create().startAll()
    service.saveProjectOverrides('p1', 'mine', { enabled: 'off', config: {} })
    expect(JSON.parse(state.get(projectPluginsKey('p1')) ?? '')).toEqual({
      'user:mine': { enabled: 'off', config: {} },
    })
    expect(Object.keys(service.projectOverrides('p1'))).toEqual(['mine'])
    expect(() =>
      service.saveProjectOverrides('p1', 'sample', { enabled: 'off', config: {} }),
    ).toThrow('This plugin has no project settings.')
  })

  it('rereads stored project overrides only after a write, not on every stderr chunk', async () => {
    scopedBundled()
    state.set(PLUGINS_STATE_KEY, JSON.stringify({ sample: { enabled: true } }))
    state.set(projectPluginsKey('p1'), JSON.stringify({ sample: { enabled: 'on' } }))
    const listPrefix = vi.spyOn(state, 'listPrefix')
    create().startAll()
    const events: number[] = []
    service.onChanged(() => events.push(events.length))
    await initializeAll()
    const child = processesIn(join(root, 'bundled', 'sample'))[0]
    expect(info('sample')?.projectEnablement).toEqual({ p1: 'on' })
    const reads = listPrefix.mock.calls.length
    const emitted = events.length
    for (let i = 0; i < 20; i++) child.stderr.write(`line ${i}\n`)
    await settle()
    expect(events.length).toBeGreaterThan(emitted)
    expect(listPrefix.mock.calls.length).toBe(reads)
    service.saveProjectOverrides('p2', 'sample', { enabled: 'off', config: {} })
    expect(info('sample')?.projectEnablement).toEqual({ p1: 'on', p2: 'off' })
  })

  it('reports corrupt project overrides on the plugin', async () => {
    scopedBundled()
    state.set(projectPluginsKey('p1'), '[')
    create({ activeProjectId: 'p1' }).startAll()
    expect(info('sample')?.error).toMatch(/Stored project plugin settings are corrupt/)
    expect(info('sample')?.shown).toBe(false)
    expect(() => service.projectOverrides('p1')).toThrow(/corrupt/)
  })
})
