import type { AgentProfilePut, AiSelectionInput } from '@shared/ipc-contract'
import {
  AGENT_PROFILES_LIBRARY_KEY,
  AI_HEADLESS_ERROR,
  AI_SELECTION_KEY,
  projectAiSelectionKey,
} from '@shared/ipc-contract'
import { AppError } from '@shared/ipc-error'
import type Database from 'better-sqlite3'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { openDatabase } from '../../db/connection'
import { runMigrations } from '../../db/migrations'
import { projectPathIdentity } from '../../db/project-identity'
import { AppStateService } from '../app-state-service'
import { AgentProfilesService } from './agent-profiles-service'
import { AiHeadlessService } from './ai-headless-service'
import { AiSelectionService } from './ai-selection-service'
import type { HeadlessRunRequest } from './headless-runner'

// Spec ai-profiles rules 12-18 and 22 through the real services and SQLite
// app_state. `test.summary` is a test-only consumer: no product consumer
// exists until NEKODE-226.

const CONSUMER = { id: 'test.summary', label: 'Test summary', description: 'Test only.' }
const OTHER = { id: 'test.other', label: 'Test other', description: 'Test only.' }

const openDatabases: Database.Database[] = []
afterEach(() => {
  for (const db of openDatabases.splice(0)) db.close()
})

function harness() {
  const db = openDatabase(':memory:')
  openDatabases.push(db)
  runMigrations(db)
  const state = new AppStateService({ db })
  for (const id of ['p1', 'p2'])
    db.prepare(
      'INSERT INTO projects (id, name, path, path_identity, created_at) VALUES (?, ?, ?, ?, ?)',
    ).run(
      id,
      `Project ${id}`,
      `/code/${id}`,
      projectPathIdentity(`/code/${id}`, process.platform),
      '2026-01-01',
    )
  const projects = {
    get: (id: string) =>
      (db.prepare('SELECT name, path FROM projects WHERE id = ?').get(id) as
        | { name: string; path: string }
        | undefined) ?? null,
  }
  const profiles: AgentProfilesService = new AgentProfilesService({
    state,
    projects,
    aiReferences: () => selection,
  })
  const selection: AiSelectionService = new AiSelectionService({
    profiles,
    projects,
    state,
    consumers: [CONSUMER, OTHER],
  })
  const add = (name: string, headless = true): string => {
    const input: AgentProfilePut = {
      id: null,
      name,
      command: `${name.toLowerCase()} "{prompt}"`,
      ...(headless ? { headlessArgs: ['-p', '{prompt}'] } : {}),
    }
    const library = profiles.put(input)
    return library.profiles[library.profiles.length - 1].id
  }
  return { db, state, projects, profiles, selection, add }
}

function failure(operation: () => unknown): AppError {
  try {
    operation()
  } catch (error) {
    expect(error).toBeInstanceOf(AppError)
    return error as AppError
  }
  throw new Error('Expected the operation to fail.')
}

describe('AI profile selection by consumers (rules 12-18, 22)', () => {
  it('resolves every step of rule 15 in order, first match wins', () => {
    const { selection, add } = harness()
    const [projectConsumer, appConsumer, projectDefault, appDefault] = [
      add('ProjectConsumer'),
      add('AppConsumer'),
      add('ProjectDefault'),
      add('AppDefault'),
    ]
    const resolve = () => selection.resolve(CONSUMER.id, 'p1', 'test')
    // Step 5: nothing selected anywhere.
    expect(resolve()).toEqual({ profileId: null, source: 'none' })
    selection.appSet({ defaultProfileId: appDefault, consumers: {} })
    expect(resolve()).toEqual({ profileId: appDefault, source: 'app-default' })
    selection.projectSet('p1', { defaultProfileId: projectDefault, consumers: {} })
    expect(resolve()).toEqual({ profileId: projectDefault, source: 'project-default' })
    selection.appSet({ defaultProfileId: appDefault, consumers: { [CONSUMER.id]: appConsumer } })
    expect(resolve()).toEqual({ profileId: appConsumer, source: 'app-consumer' })
    selection.projectSet('p1', {
      defaultProfileId: projectDefault,
      consumers: { [CONSUMER.id]: projectConsumer },
    })
    expect(resolve()).toEqual({ profileId: projectConsumer, source: 'project-consumer' })
    // Another project and another consumer do not see p1's or this consumer's overrides.
    expect(selection.resolve(CONSUMER.id, 'p2', 'test')).toEqual({
      profileId: appConsumer,
      source: 'app-consumer',
    })
    expect(selection.resolve(OTHER.id, 'p1', 'test')).toEqual({
      profileId: projectDefault,
      source: 'project-default',
    })
    // Without a project, the project steps are skipped.
    expect(selection.resolve(OTHER.id, null, 'test')).toEqual({
      profileId: appDefault,
      source: 'app-default',
    })
    expect(selection.list('p1').map((entry) => [entry.consumer.id, entry.profileName])).toEqual([
      [CONSUMER.id, 'ProjectConsumer'],
      [OTHER.id, 'ProjectDefault'],
    ])
  })

  it('ignores the project chat/task default and the Agents opt-in', () => {
    const { selection, profiles, add } = harness()
    const chatOnly = add('ChatOnly', false)
    const headless = add('Headless')
    profiles.selectionSet('p1', { selectedIds: [chatOnly, headless], defaultId: headless })
    expect(selection.resolve(CONSUMER.id, 'p1', 'test')).toEqual({
      profileId: null,
      source: 'none',
    })
  })

  it('stores selections as versioned app_state documents and refuses invalid saves atomically', () => {
    const { selection, state, add } = harness()
    const headless = add('Headless')
    const chatOnly = add('ChatOnly', false)
    selection.appSet({ defaultProfileId: headless, consumers: { [CONSUMER.id]: headless } })
    expect(JSON.parse(state.get(AI_SELECTION_KEY) as string)).toEqual({
      version: 1,
      defaultProfileId: headless,
      consumers: { [CONSUMER.id]: headless },
    })
    const before = state.get(AI_SELECTION_KEY)
    const invalid: AiSelectionInput[] = [
      { defaultProfileId: chatOnly, consumers: {} },
      { defaultProfileId: 'missing', consumers: {} },
      { defaultProfileId: null, consumers: { [CONSUMER.id]: chatOnly } },
      { defaultProfileId: null, consumers: { unregistered: headless } },
    ]
    for (const input of invalid) {
      expect(failure(() => selection.appSet(input)).code).toBe('validation')
    }
    expect(state.get(AI_SELECTION_KEY)).toBe(before)
    expect(
      failure(() => selection.projectSet('gone', { defaultProfileId: null, consumers: {} })).code,
    ).toBe('not_found')
  })

  it('reports a dangling or malformed stored document as an explicit error, never a reset', () => {
    const { selection, state, add } = harness()
    add('Headless')
    state.set(
      projectAiSelectionKey('p1'),
      JSON.stringify({ version: 1, defaultProfileId: 'deleted', consumers: {} }),
    )
    const dangling = failure(() => selection.projectGet('p1'))
    expect(dangling.detail).toBe(AI_HEADLESS_ERROR.selectionInvalid)
    expect(dangling.message).toMatch(/Project p1/)
    expect(failure(() => selection.resolve(CONSUMER.id, 'p1', 'test')).detail).toBe(
      AI_HEADLESS_ERROR.selectionInvalid,
    )
    for (const raw of [
      '{',
      '[]',
      JSON.stringify({ version: 2, defaultProfileId: null, consumers: {} }),
    ]) {
      state.set(AI_SELECTION_KEY, raw)
      expect(failure(() => selection.appGet()).detail).toBe(AI_HEADLESS_ERROR.selectionInvalid)
      expect(state.get(AI_SELECTION_KEY)).toBe(raw)
    }
  })

  it('refuses an unregistered consumer', () => {
    const { selection } = harness()
    expect(failure(() => selection.resolve('nope', null, 'test')).detail).toBe(
      AI_HEADLESS_ERROR.consumerNotFound,
    )
  })

  it('refuses deleting a referenced profile or removing its headless mode, naming each place', () => {
    const { selection, profiles, state, add } = harness()
    const id = add('Shared')
    selection.appSet({ defaultProfileId: id, consumers: { [CONSUMER.id]: id } })
    selection.projectSet('p2', { defaultProfileId: null, consumers: { [OTHER.id]: id } })
    const library = state.get(AGENT_PROFILES_LIBRARY_KEY)
    const deletion = failure(() => profiles.delete(id))
    expect(deletion.code).toBe('conflict')
    expect(deletion.detail).toBe(AI_HEADLESS_ERROR.profileReferenced)
    for (const place of [
      'App Settings: Default AI profile',
      'App Settings: Test summary',
      'Project "Project p2": Test other',
    ])
      expect(deletion.message).toContain(place)
    const removal = failure(() =>
      profiles.put({ id, name: 'Shared', command: 'shared "{prompt}"' }),
    )
    expect(removal.detail).toBe(AI_HEADLESS_ERROR.profileReferenced)
    expect(state.get(AGENT_PROFILES_LIBRARY_KEY)).toBe(library)
    // Editing the headless argv keeps the mode and is allowed.
    profiles.put({ id, name: 'Shared', command: 'shared "{prompt}"', headlessArgs: ['{prompt}'] })
    // Once nothing references it, both changes succeed.
    selection.appSet({ defaultProfileId: null, consumers: {} })
    selection.projectSet('p2', { defaultProfileId: null, consumers: {} })
    profiles.put({ id, name: 'Shared', command: 'shared "{prompt}"' })
    expect(profiles.delete(id).profiles).toEqual([])
  })

  it('names project chat profiles, headless selections and plugins in one refusal, before any change', () => {
    const { selection, profiles, state, add } = harness()
    const id = add('Shared')
    const free = add('Free')
    profiles.selectionSet('p1', { selectedIds: [id], defaultId: null })
    selection.projectSet('p2', { defaultProfileId: id, consumers: {} })
    selection.addReferenceSource((profileId) =>
      profileId === id ? ['Plugin "Example": AI profile'] : [],
    )
    const library = state.get(AGENT_PROFILES_LIBRARY_KEY)
    const refusal = failure(() => profiles.assertRemovable(id, 'delete'))
    expect(refusal.code).toBe('conflict')
    expect(refusal.message).toBe(
      'Cannot delete "Shared" while it is selected in: Project "Project p1": Chat and task profiles; Project "Project p2": Default AI profile; Plugin "Example": AI profile. Change these selections first.',
    )
    expect(failure(() => profiles.delete(id)).message).toBe(refusal.message)
    // A chat profile needs no headless mode, so it does not block removing that mode.
    const headless = failure(() => profiles.assertRemovable(id, 'headless')).message
    expect(headless).toContain('remove the headless mode of "Shared"')
    expect(headless).not.toContain('Chat and task profiles')
    expect(state.get(AGENT_PROFILES_LIBRARY_KEY)).toBe(library)
    expect(() => profiles.assertRemovable(free, 'delete')).not.toThrow()
    expect(() => profiles.assertRemovable(free, 'headless')).not.toThrow()
    expect(failure(() => profiles.assertRemovable('gone', 'delete')).code).toBe('not_found')
  })

  it('lets a later stage add reference sources such as plugin fields', () => {
    const { selection, profiles, add } = harness()
    const id = add('PluginOnly')
    selection.addReferenceSource((profileId) =>
      profileId === id ? ['Plugin "Example": AI profile'] : [],
    )
    expect(failure(() => profiles.delete(id)).message).toContain('Plugin "Example": AI profile')
  })

  it('deleting a project deletes its AI overrides only', () => {
    const { selection, state, add } = harness()
    const id = add('Headless')
    selection.appSet({ defaultProfileId: id, consumers: {} })
    selection.projectSet('p1', { defaultProfileId: id, consumers: {} })
    selection.cleanupProject('p1')
    expect(state.get(projectAiSelectionKey('p1'))).toBeNull()
    expect(state.get(AI_SELECTION_KEY)).not.toBeNull()
  })

  it('never blocks a profile change with the override of a project that no longer exists', () => {
    const { db, selection, profiles, state, add } = harness()
    const id = add('Orphaned')
    selection.projectSet('p1', { defaultProfileId: id, consumers: {} })
    // A failed cleanup in projects:remove left the override behind.
    db.prepare('DELETE FROM projects WHERE id = ?').run('p1')
    expect(selection.references(id, 'test')).toEqual([])
    expect(state.get(projectAiSelectionKey('p1'))).toBeNull()
    expect(profiles.delete(id).profiles).toEqual([])
  })
})

describe('headless run for a consumer (rule 17)', () => {
  function runHarness() {
    const base = harness()
    const run = vi.fn(async (request: HeadlessRunRequest) => `ran ${request.profile.name}`)
    const headless = new AiHeadlessService({
      profiles: base.profiles,
      projects: base.projects,
      runner: { run },
      homeDir: '/home/me',
      selection: base.selection,
      shellChoice: (projectId) => (projectId === 'p1' ? 'wsl:Ubuntu' : null),
    })
    return { ...base, run, headless }
  }

  it('resolves in main, re-reads the current definition and runs in the project environment', async () => {
    const { selection, profiles, add, run, headless } = runHarness()
    const id = add('Summarizer')
    selection.projectSet('p1', { defaultProfileId: null, consumers: { [CONSUMER.id]: id } })
    profiles.put({
      id,
      name: 'Edited',
      command: 'edited "{prompt}"',
      headlessArgs: ['x', '{prompt}'],
    })
    await expect(headless.runForConsumer(CONSUMER.id, 'p1', 'text')).resolves.toEqual({
      text: 'ran Edited',
    })
    expect(run).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: 'text',
        cwd: '/code/p1',
        shellChoice: 'wsl:Ubuntu',
        profile: expect.objectContaining({ executable: 'edited', headlessArgs: ['x', '{prompt}'] }),
      }),
    )
  })

  it('refuses a consumer without an effective profile and runs nothing', async () => {
    const { run, headless } = runHarness()
    const error = await headless.runForConsumer(CONSUMER.id, null, 'text').catch((e) => e)
    expect((error as AppError).detail).toBe(AI_HEADLESS_ERROR.noEffectiveProfile)
    const unknown = await headless.runForConsumer('nope', null, 'text').catch((e) => e)
    expect((unknown as AppError).detail).toBe(AI_HEADLESS_ERROR.consumerNotFound)
    expect(run).not.toHaveBeenCalled()
  })

  it('cancels a request only for the window that started it', async () => {
    const { selection, add, run, headless } = runHarness()
    selection.appSet({ defaultProfileId: add('Slow'), consumers: {} })
    let signal: AbortSignal | undefined
    run.mockImplementation(
      (request) =>
        new Promise((_resolve, reject) => {
          signal = request.signal
          request.signal?.addEventListener('abort', () =>
            reject(new AppError('conflict', 'The AI run was cancelled.')),
          )
        }),
    )
    const pending = headless.runForConsumer(CONSUMER.id, null, 'p', {
      senderId: 1,
      requestId: 'r1',
    })
    await vi.waitFor(() => expect(signal).toBeDefined())
    headless.cancel({ senderId: 2, requestId: 'r1' })
    expect(signal?.aborted).toBe(false)
    await expect(
      headless.runForConsumer(CONSUMER.id, null, 'p', { senderId: 1, requestId: 'r1' }),
    ).rejects.toMatchObject({ code: 'conflict' })
    headless.cancel({ senderId: 1, requestId: 'r1' })
    expect(signal?.aborted).toBe(true)
    await expect(pending).rejects.toThrow(/cancelled/)
  })
})
