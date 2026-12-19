import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PLUGIN_AI_RUN_ERROR_CODE } from '@shared/contracts/plugins-contract'
import { AI_HEADLESS_ERROR } from '@shared/ipc-contract'
import { AppError } from '@shared/ipc-error'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NotificationService } from '../notifications/notification-service'
import { type PluginAiHost, PluginService } from './plugin-service'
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

// ai-profiles spec rules 18-21: the host API 5 `aiProfile` field and the
// plugin-to-host request `ai/run`. The AI host is a fake; the headless runner
// and the selection order have their own tests.

const AI_FIELD = {
  key: 'ai',
  label: 'AI profile',
  type: 'aiProfile',
  projectOverridable: true,
}

interface Run {
  profileId: string
  projectId: string | null
  prompt: string
  signal: AbortSignal
  resolve(text: string): void
  reject(error: Error): void
}

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await new Promise<void>((resolve) => process.nextTick(resolve))
}

let root: string
let spawner: FakeSpawner
let state: MemoryState
let service: PluginService
let runs: Run[]
let defaults: Record<string, string | null>
let ai: PluginAiHost

function create(activeProjectId?: string, withAi = true): PluginService {
  service = new PluginService({
    state,
    userPluginsDir: join(root, 'user'),
    bundledDirectories: [join(root, 'bundled', 'sample')],
    safeStorage: fakeSafeStorage,
    host: { name: 'NeKode', version: '9.9.9' },
    notifications: new NotificationService(),
    openExternal: async () => undefined,
    listWslDistributions: async () => [],
    platform: 'linux',
    spawn: spawner.spawn,
    killTree: spawner.killTree,
    activeProjectId,
    projectExists: (projectId) => projectId !== 'gone',
    projectName: (projectId) => (projectId === 'gone' ? null : `Name ${projectId}`),
    ...(withAi ? { ai } : {}),
    log: () => undefined,
  })
  return service
}

function writeSample(overrides: Record<string, unknown> = {}): void {
  writeManifest(
    join(root, 'bundled', 'sample'),
    manifest({ apiVersion: 5, projectScoped: true, configSchema: [AI_FIELD], ...overrides }),
  )
}

async function start(
  options: { apiVersion?: number; activeProjectId?: string; withAi?: boolean } = {},
): Promise<FakeChild> {
  create(options.activeProjectId, options.withAi).startAll()
  await settle()
  const child = spawner.children.at(-1)
  if (!child) throw new Error('no plugin process')
  child.answer('initialize', { apiVersion: options.apiVersion ?? 5 })
  await settle()
  return child
}

function answer(child: FakeChild, id: number): Record<string, unknown> | undefined {
  return child.received.find((message) => message.id === id && message.method === undefined)
}

async function request(child: FakeChild, id: number, params: unknown = { prompt: 'Hi' }) {
  child.send({ id, method: 'ai/run', params })
  await settle()
}

function save(config: Record<string, string>): void {
  state.set(PLUGINS_STATE_KEY, JSON.stringify({ sample: { enabled: true, config } }))
}

beforeEach(() => {
  vi.useFakeTimers()
  root = mkdtempSync(join(tmpdir(), 'nekode-plugin-ai-'))
  writeSample()
  spawner = fakeSpawner()
  state = new MemoryState()
  state.set(PLUGINS_STATE_KEY, JSON.stringify({ sample: { enabled: true } }))
  runs = []
  defaults = {}
  ai = {
    profileProblem: (profileId) =>
      profileId === 'fast' || profileId === 'smart'
        ? null
        : profileId === 'chat'
          ? 'must be an AI profile with headless mode ("Chat" has none)'
          : 'must be an existing AI profile',
    defaultProfileId: vi.fn((projectId: string | null) => defaults[projectId ?? ''] ?? null),
    run: vi.fn(
      (profileId: string, projectId: string | null, prompt: string, signal: AbortSignal) =>
        new Promise<string>((resolve, reject) => {
          runs.push({ profileId, projectId, prompt, signal, resolve, reject })
          signal.addEventListener('abort', () =>
            reject(
              new AppError(
                'conflict',
                'The AI run was cancelled.',
                'plugins:aiRun',
                undefined,
                AI_HEADLESS_ERROR.cancelled,
              ),
            ),
          )
        }),
    ),
  }
})

afterEach(() => {
  vi.useRealTimers()
  rmSync(root, { recursive: true, force: true })
})

describe('ai/run resolution (ai-profiles rule 20)', () => {
  it('runs the plugin field value and answers the whole text', async () => {
    save({ ai: 'fast' })
    const child = await start()
    await request(child, 1, { prompt: 'Summarize "this"\n$(x)' })
    expect(
      runs.map(({ profileId, projectId, prompt }) => ({ profileId, projectId, prompt })),
    ).toEqual([{ profileId: 'fast', projectId: null, prompt: 'Summarize "this"\n$(x)' }])
    runs[0].resolve('the answer\n')
    await settle()
    expect(answer(child, 1)).toMatchObject({ result: { text: 'the answer\n' } })
    expect(ai.defaultProfileId).not.toHaveBeenCalled()
  })

  it('prefers the active project override, then the global value, then the defaults', async () => {
    save({ ai: 'fast' })
    state.set(projectPluginsKey('p1'), JSON.stringify({ sample: { config: { ai: 'smart' } } }))
    const child = await start({ activeProjectId: 'p1' })
    await request(child, 1)
    expect(runs[0]).toMatchObject({ profileId: 'smart', projectId: 'p1' })
    runs[0].resolve('one')
    await settle()

    service.setActiveProject('p2')
    await request(child, 2)
    expect(runs[1]).toMatchObject({ profileId: 'fast', projectId: 'p2' })
    runs[1].resolve('two')
    await settle()

    // Empty field: rule 15 from step 3 (project default, then app default).
    save({})
    defaults.p2 = 'smart'
    await request(child, 3)
    expect(ai.defaultProfileId).toHaveBeenLastCalledWith('p2')
    expect(runs[2]).toMatchObject({ profileId: 'smart', projectId: 'p2' })
  })

  it('answers the no-effective-profile error when nothing applies', async () => {
    const child = await start()
    await request(child, 1)
    expect(runs).toEqual([])
    expect(answer(child, 1)).toMatchObject({
      error: {
        code: PLUGIN_AI_RUN_ERROR_CODE,
        message: expect.stringContaining('No AI profile is selected for Sample'),
        data: { code: AI_HEADLESS_ERROR.noEffectiveProfile },
      },
    })
  })

  it('keeps the project of the run when the active project changes', async () => {
    save({ ai: 'fast' })
    const child = await start({ activeProjectId: 'p1' })
    await request(child, 1)
    service.setActiveProject('p2')
    runs[0].resolve('done')
    await settle()
    expect(runs[0].projectId).toBe('p1')
    expect(answer(child, 1)).toMatchObject({ result: { text: 'done' } })
  })

  it('carries the typed error code and its details', async () => {
    save({ ai: 'fast' })
    const child = await start()
    await request(child, 1)
    runs[0].reject(
      new AppError(
        'unknown',
        'The AI profile command exited with code 3.',
        'plugins:aiRun',
        undefined,
        AI_HEADLESS_ERROR.exit,
        { exitCode: '3', stderrTail: 'boom' },
      ),
    )
    await settle()
    // The API 5 contract: `data.exitCode` is a JSON number (plugin-system spec).
    expect(answer(child, 1)).toMatchObject({
      error: {
        code: PLUGIN_AI_RUN_ERROR_CODE,
        message: 'The AI profile command exited with code 3.',
      },
    })
    expect((answer(child, 1)?.error as { data?: unknown } | undefined)?.data).toEqual({
      code: AI_HEADLESS_ERROR.exit,
      exitCode: 3,
      stderrTail: 'boom',
    })
    // An SSH or WSL error without an AI code names its AppError code.
    await request(child, 2)
    runs[1].reject(new AppError('network', 'The SSH connection was lost.'))
    await settle()
    expect(answer(child, 2)).toMatchObject({ error: { data: { code: 'network' } } })
    // A CLI stopped by a signal has no exit code, so `data.exitCode` is absent.
    await request(child, 3)
    runs[2].reject(
      new AppError(
        'unknown',
        'The AI profile command was stopped by signal SIGKILL.',
        'plugins:aiRun',
        undefined,
        AI_HEADLESS_ERROR.exit,
      ),
    )
    await settle()
    expect((answer(child, 3)?.error as { data?: unknown } | undefined)?.data).toEqual({
      code: AI_HEADLESS_ERROR.exit,
    })
  })
})

describe('ai/run protocol errors (ai-profiles rule 20)', () => {
  it.each([1, 2, 3, 4])('is an unknown method for API %i', async (apiVersion) => {
    writeSample({ apiVersion, projectScoped: false, configSchema: [] })
    const child = await start({ apiVersion })
    await request(child, 1)
    expect(answer(child, 1)).toMatchObject({ error: { code: -32601 } })
    expect(runs).toEqual([])
    expect(child.killed).toBe(false)
  })

  it('is refused for an API 5 plugin without an aiProfile field', async () => {
    writeSample({ configSchema: [] })
    const child = await start()
    await request(child, 1)
    expect(answer(child, 1)).toMatchObject({
      error: { code: -32601, message: expect.stringContaining('aiProfile field') },
    })
  })

  it.each([
    ['missing params', undefined],
    ['an empty prompt', { prompt: ' ' }],
    ['a non-string prompt', { prompt: 3 }],
    ['an unknown field', { prompt: 'x', profile: 'fast' }],
  ])('answers invalid params for %s', async (_name, params) => {
    save({ ai: 'fast' })
    const child = await start()
    child.send({ id: 1, method: 'ai/run', ...(params === undefined ? {} : { params }) })
    await settle()
    expect(answer(child, 1)).toMatchObject({ error: { code: -32602 } })
    expect(runs).toEqual([])
  })

  it('fails explicitly without an AI host', async () => {
    save({ ai: 'fast' })
    const child = await start({ withAi: false })
    await request(child, 1)
    expect(answer(child, 1)).toMatchObject({ error: { code: -32603 } })
  })
})

describe('ai/run busy and cancellation (ai-profiles rules 20-21)', () => {
  it('refuses a second concurrent run as busy without queueing it', async () => {
    save({ ai: 'fast' })
    const child = await start()
    await request(child, 1)
    await request(child, 2)
    expect(runs).toHaveLength(1)
    expect(answer(child, 2)).toMatchObject({
      error: { code: PLUGIN_AI_RUN_ERROR_CODE, data: { code: AI_HEADLESS_ERROR.pluginBusy } },
    })
    runs[0].resolve('first')
    await settle()
    expect(answer(child, 1)).toMatchObject({ result: { text: 'first' } })
    // The slot is free again after the run settled.
    await request(child, 3)
    expect(runs).toHaveLength(2)
  })

  it('cancels the run named by $/cancelRequest and ignores other ids', async () => {
    save({ ai: 'fast' })
    const child = await start()
    await request(child, 'a' as unknown as number)
    child.send({ method: '$/cancelRequest', params: { id: 'other' } })
    await settle()
    expect(runs[0].signal.aborted).toBe(false)
    child.send({ method: '$/cancelRequest', params: { id: 'a' } })
    await settle()
    expect(runs[0].signal.aborted).toBe(true)
    expect(child.received.find((m) => m.id === 'a')).toMatchObject({
      error: { data: { code: AI_HEADLESS_ERROR.cancelled } },
    })
    expect(child.killed).toBe(false)
  })

  it('treats $/cancelRequest from an API 4 plugin as an unknown notification', async () => {
    writeSample({ apiVersion: 4, projectScoped: false, configSchema: [] })
    const child = await start({ apiVersion: 4 })
    child.send({ method: '$/cancelRequest', params: { id: 1 } })
    await settle()
    expect(child.killed).toBe(true)
  })

  it('cancels the run when the plugin exits, is disabled or the app quits', async () => {
    save({ ai: 'fast' })
    let child = await start()
    await request(child, 1)
    child.exit(1)
    await settle()
    expect(runs[0].signal.aborted).toBe(true)

    child = await start()
    await request(child, 1)
    const stopped = service.setEnabled('sample', false)
    await vi.advanceTimersByTimeAsync(5000)
    await stopped
    expect(runs[1].signal.aborted).toBe(true)

    save({ ai: 'fast' })
    child = await start()
    await request(child, 1)
    const quit = service.shutdown()
    await vi.advanceTimersByTimeAsync(5000)
    await quit
    expect(runs[2].signal.aborted).toBe(true)
  })

  it('keeps the busy slot after a crash until the cancelled run settles (rule 21)', async () => {
    save({ ai: 'fast' })
    // A cancelled CLI still runs until its process tree is gone: the run
    // settles only when the test says so, not on abort.
    const pending: Array<{ signal: AbortSignal; settle(): void }> = []
    vi.mocked(ai.run).mockImplementation(
      (_profileId, _projectId, _prompt, signal) =>
        new Promise<string>((_resolve, reject) => {
          pending.push({
            signal,
            settle: () => reject(new AppError('conflict', 'The AI run was cancelled.')),
          })
        }),
    )
    const first = await start()
    await request(first, 1)
    first.exit(1)
    await settle()
    expect(pending[0].signal.aborted).toBe(true)

    // The restart after the crash backoff gets a new process.
    await vi.advanceTimersByTimeAsync(1000)
    const second = spawner.children.at(-1)
    if (!second || second === first) throw new Error('the plugin did not restart')
    second.answer('initialize', { apiVersion: 5 })
    await settle()
    await request(second, 1)
    expect(pending).toHaveLength(1)
    expect(answer(second, 1)).toMatchObject({
      error: { code: PLUGIN_AI_RUN_ERROR_CODE, data: { code: AI_HEADLESS_ERROR.pluginBusy } },
    })

    pending[0].settle()
    await settle()
    await request(second, 2)
    expect(pending).toHaveLength(2)
  })
})

describe('aiProfile values (ai-profiles rules 16, 18)', () => {
  it('saves only an existing profile with headless mode, naming the field', async () => {
    create().startAll()
    service.saveConfig('sample', { ai: 'fast' })
    expect(JSON.parse(state.get(PLUGINS_STATE_KEY) ?? '{}').sample.config).toEqual({ ai: 'fast' })
    for (const [id, message] of [
      ['missing', 'AI profile must be an existing AI profile.'],
      ['chat', 'AI profile must be an AI profile with headless mode ("Chat" has none).'],
    ]) {
      let error: unknown
      try {
        service.saveConfig('sample', { ai: id })
      } catch (caught) {
        error = caught
      }
      expect(error).toMatchObject({ code: 'validation', message, detail: 'ai' })
      expect(() =>
        service.saveProjectOverrides('p1', 'sample', { enabled: 'inherit', config: { ai: id } }),
      ).toThrow(message)
    }
    // Clearing uses the default.
    service.saveConfig('sample', { ai: null })
    expect(JSON.parse(state.get(PLUGINS_STATE_KEY) ?? '{}').sample.config).toEqual({})
    service.saveProjectOverrides('p1', 'sample', { enabled: 'inherit', config: { ai: 'smart' } })
    expect(service.projectOverrides('p1').sample.config).toEqual({ ai: 'smart' })
  })

  it('names every plugin value that references a profile, skipping removed projects', () => {
    save({ ai: 'fast' })
    state.set(projectPluginsKey('p1'), JSON.stringify({ sample: { config: { ai: 'fast' } } }))
    state.set(projectPluginsKey('p2'), JSON.stringify({ sample: { config: { ai: 'smart' } } }))
    state.set(projectPluginsKey('gone'), JSON.stringify({ sample: { config: { ai: 'fast' } } }))
    create().startAll()
    expect(service.aiProfileReferences('fast', 'test')).toEqual([
      'Plugin "Sample": AI profile',
      'Plugin "Sample" in project "Name p1": AI profile',
    ])
    expect(service.aiProfileReferences('smart', 'test')).toEqual([
      'Plugin "Sample" in project "Name p2": AI profile',
    ])
    expect(service.aiProfileReferences('other', 'test')).toEqual([])
  })

  it('fails the reference check on corrupt stored settings instead of allowing the change', () => {
    state.set(PLUGINS_STATE_KEY, '{')
    create().startAll()
    expect(() => service.aiProfileReferences('fast', 'test')).toThrow(/corrupt/)
  })

  it('skips a corrupt override of a removed project but fails on one of an existing project', () => {
    save({ ai: 'fast' })
    state.set(projectPluginsKey('gone'), '{')
    create().startAll()
    expect(service.aiProfileReferences('fast', 'test')).toEqual(['Plugin "Sample": AI profile'])
    state.set(projectPluginsKey('p1'), '{')
    expect(() => service.aiProfileReferences('fast', 'test')).toThrow(/corrupt/)
  })
})
