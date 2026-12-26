import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AppError, type AppErrorCode } from '@shared/ipc-error'
import { afterEach, describe, expect, it } from 'vitest'
import { openDatabase } from '../db/connection'
import { runMigrations } from '../db/migrations'
import { ChatService } from './chat-service'
import { ProjectService } from './project-service'
import { shellDisplayName } from './terminal/terminal-service'

// ChatService unit tests on an :memory: database (pattern: db.test.ts),
// including the service-level cascade when a project is removed and the
// chat-removal close flow (spec Behaviour 11). Chat creation takes no name
// (spec Behaviour 3): the name is the shell-derived display label and may
// repeat within a project.

const openDatabases: Array<{ close(): void }> = []

afterEach(() => {
  while (openDatabases.length > 0) {
    openDatabases.pop()?.close()
  }
})

interface ServiceBundle {
  db: ReturnType<typeof openDatabase>
  projects: ProjectService
  chats: ChatService
  /** Builds an extra ChatService over the same database with its own name. */
  chatsNamed: (chatName: () => string) => ChatService
}

function createServices(options: { chatName?: () => string } = {}): ServiceBundle {
  const db = openDatabase(':memory:')
  openDatabases.push(db)
  runMigrations(db)
  const projects = new ProjectService({
    db,
    fs: {
      stat: () => ({ isDirectory: () => true }),
    },
  })
  return {
    db,
    projects,
    chats: new ChatService({ db, chatName: options.chatName }),
    chatsNamed: (chatName: () => string) => new ChatService({ db, chatName }),
  }
}

function expectAppError(run: () => unknown, code: AppErrorCode): AppError {
  try {
    run()
  } catch (error) {
    if (error instanceof AppError) {
      expect(error.code).toBe(code)
      return error
    }
    throw error
  }
  throw new Error('expected the call to throw an AppError')
}

const demoPath = join(tmpdir(), 'nekode-chat-service-tests', 'demo-project')
const otherPath = join(tmpdir(), 'nekode-chat-service-tests', 'other-project')

// The launch flow that owns the name supplies its own channel; the service
// stamps it on the errors that flow can surface (spec Errors).
const NAMED_CHANNEL = 'chats:createWithAgent'

describe('ChatService', () => {
  it('create takes no name and stores the shell-named chat (no status field)', () => {
    const { projects, chats } = createServices({ chatName: () => 'PowerShell' })
    const project = projects.add(demoPath)

    const created = chats.create(project.id)
    expect(created.id.length).toBeGreaterThan(0)
    expect(created.projectId).toBe(project.id)
    expect(created.name).toBe('[PowerShell]')
    // The chat model has no task status (spec Data/API): the payload shape
    // itself is the contract.
    expect(created).toEqual({ id: created.id, projectId: project.id, name: '[PowerShell]' })
    expect(chats.get(created.id)).toEqual(created)
    expect(chats.list(project.id)).toEqual([created])
  })

  it('derives the default name from the platform shell (same config as the PTY)', () => {
    const { projects, chats } = createServices()
    const project = projects.add(demoPath)

    const created = chats.create(project.id)
    expect(created.name).toBe(`[${shellDisplayName()}]`)
    expect(created.name.length).toBeGreaterThan(0)
  })

  it('stores the shell prefix with an optional trimmed profile name', () => {
    const { projects, chats } = createServices({ chatName: () => 'PowerShell' })
    const project = projects.add(demoPath)
    const named = chats.createNamed(project.id, '  Codex  ', NAMED_CHANNEL)
    expect(named.name).toBe('[PowerShell] Codex')
    const shell = chats.create(project.id)
    expect(shell.name).toBe('[PowerShell]')
    expect(
      chats
        .list(project.id)
        .map((chat) => chat.name)
        .sort(),
    ).toEqual(['[PowerShell]', '[PowerShell] Codex'])
  })

  it('round-trips launch identity independently of the profile display name', () => {
    const { db, projects, chats } = createServices({ chatName: () => 'PS7' })
    const project = projects.add(demoPath)
    const chat = chats.createNamed(project.id, 'Code analysis', NAMED_CHANNEL, {
      taskRef: 'NEKODE-42',
      agentName: 'Claude',
    })
    expect(chat).toMatchObject({
      name: '[PS7] Code analysis',
      taskRef: 'NEKODE-42',
      agentName: 'Claude',
    })
    const reopened = new ChatService({ db, chatName: () => 'bash' })
    expect(reopened.get(chat.id)).toEqual(chat)
    expect(reopened.list(project.id)).toEqual([chat])
  })

  it.each([{ agentName: ' ' }, { taskRef: '' }])(
    'rejects blank launch identity before inserting a chat: %j',
    (identity) => {
      const { projects, chats } = createServices()
      const project = projects.add(demoPath)
      expectAppError(
        () => chats.createNamed(project.id, 'Analysis', NAMED_CHANNEL, identity),
        'validation',
      )
      expect(chats.list(project.id)).toEqual([])
    },
  )

  it('sets, trims, round-trips and clears a manual session name (session-titles)', () => {
    const { db, projects, chats } = createServices({ chatName: () => 'bash' })
    const project = projects.add(demoPath)
    const chat = chats.createNamed(project.id, 'Claude', NAMED_CHANNEL, { taskRef: 'NEKODE-7' })
    expect(chat.customName).toBeUndefined()

    const renamed = chats.rename(chat.id, '  Login bug  ')
    expect(renamed).toEqual({ ...chat, customName: 'Login bug' })
    const reopened = new ChatService({ db, chatName: () => 'zsh' })
    expect(reopened.get(chat.id)).toEqual(renamed)
    expect(reopened.list(project.id)).toEqual([renamed])

    expect(chats.rename(chat.id, '   ')).toEqual(chat)
    expect(chats.rename(chat.id, 'Again').customName).toBe('Again')
    expect(chats.rename(chat.id, null)).toEqual(chat)
    expect(chats.get(chat.id)).toEqual(chat)
  })

  it('hides a chat, keeps it across a reopen and shows it again (left-panel)', () => {
    const { db, projects, chats } = createServices()
    const project = projects.add(demoPath)
    const chat = chats.create(project.id)
    const other = chats.create(project.id)
    expect(chat.hidden).toBeUndefined()

    expect(chats.setHidden(chat.id, true)).toEqual({ ...chat, hidden: true })
    const reopened = new ChatService({ db })
    const stored = reopened.list(project.id)
    expect(stored.find((item) => item.id === chat.id)?.hidden).toBe(true)
    expect(stored.find((item) => item.id === other.id)?.hidden).toBeUndefined()

    expect(chats.setHidden(chat.id, false)).toEqual(chat)
    expect(expectAppError(() => chats.setHidden('missing', true), 'not_found').channel).toBe(
      'chats:setHidden',
    )
  })

  it.each([
    ['over 120 characters', 'x'.repeat(121)],
    ['a control character', 'bad\u0007name'],
    ['a newline', 'two\nlines'],
  ])('rejects a manual name with %s without writing', (_label, name) => {
    const { projects, chats } = createServices()
    const project = projects.add(demoPath)
    const chat = chats.create(project.id)
    chats.rename(chat.id, 'Keep')
    const error = expectAppError(() => chats.rename(chat.id, name), 'validation')
    expect(error.channel).toBe('chats:rename')
    expect(chats.get(chat.id)?.customName).toBe('Keep')
  })

  it('accepts a manual name of exactly 120 characters, counted as code points', () => {
    const { projects, chats } = createServices()
    const project = projects.add(demoPath)
    const chat = chats.create(project.id)
    expect(chats.rename(chat.id, 'y'.repeat(120)).customName).toBe('y'.repeat(120))
    const emoji = '\u{1F600}'.repeat(120)
    expect(chats.rename(chat.id, emoji).customName).toBe(emoji)
    expectAppError(() => chats.rename(chat.id, `${emoji}x`), 'validation')
  })

  it('renaming an unknown chat is not_found and creates no row', () => {
    const { projects, chats } = createServices()
    const project = projects.add(demoPath)
    expectAppError(() => chats.rename('missing', 'Name'), 'not_found')
    expect(chats.list(project.id)).toEqual([])
  })

  it('uses each project shell and preserves the name after the shell setting changes', () => {
    const { db, projects } = createServices()
    const project = projects.add(demoPath)
    const otherProject = projects.add(otherPath)
    let projectShell = '  bash  '
    const chats = new ChatService({
      db,
      chatNameForProject: (id) => (id === project.id ? projectShell : 'PowerShell 7'),
    })
    const named = chats.createNamed(project.id, 'Codex', NAMED_CHANNEL)
    const shell = chats.create(otherProject.id)
    expect(named.name).toBe('[bash] Codex')
    expect(shell.name).toBe('[PowerShell 7]')

    projectShell = 'zsh'
    expect(chats.get(named.id)).toEqual(named)
    expect(chats.list(project.id)).toEqual([named])
    expect(chats.create(project.id).name).toBe('[zsh]')
  })

  it('rejects an empty profile or shell without storing a chat', () => {
    const { projects, chats, chatsNamed } = createServices({ chatName: () => 'PowerShell' })
    const project = projects.add(demoPath)
    const emptyProfile = expectAppError(
      () => chats.createNamed(project.id, '   ', NAMED_CHANNEL),
      'validation',
    )
    // The owning flow's channel travels with the error (spec Errors): the
    // renderer's notice can name the launch that failed.
    expect(emptyProfile.channel).toBe(NAMED_CHANNEL)
    expectAppError(
      () => chatsNamed(() => '  ').createNamed(project.id, 'Codex', NAMED_CHANNEL),
      'validation',
    )
    expect(chats.list(project.id)).toEqual([])
  })

  it('rejects an empty derived name', () => {
    const { projects, chats } = createServices({ chatName: () => '   ' })
    const project = projects.add(demoPath)
    expectAppError(() => chats.create(project.id), 'validation')
    expect(chats.list(project.id)).toEqual([])
  })

  it('keeps existing chat names unchanged when listing or reopening them', () => {
    const { db, projects, chats } = createServices({ chatName: () => 'bash' })
    const project = projects.add(demoPath)
    const insert = db.prepare(
      'INSERT INTO chats (id, project_id, name, created_at) VALUES (?, ?, ?, ?)',
    )
    insert.run('legacy-shell', project.id, 'PowerShell', '2026-10-08T00:00:00Z')
    insert.run('legacy-profile', project.id, 'Codex', '2026-10-08T00:00:01Z')
    const existing = [
      { id: 'legacy-shell', projectId: project.id, name: 'PowerShell' },
      { id: 'legacy-profile', projectId: project.id, name: 'Codex' },
    ]
    expect(chats.list(project.id)).toEqual(existing)
    expect(chats.get('legacy-profile')).toEqual(existing[1])
  })

  it('allows two chats with the same name within one project (spec Business rules)', () => {
    const { projects, chats } = createServices({ chatName: () => 'PowerShell' })
    const project = projects.add(demoPath)

    const first = chats.create(project.id)
    const second = chats.create(project.id)
    expect(second.name).toBe(first.name)
    expect(second.id).not.toBe(first.id)
    expect(chats.list(project.id)).toHaveLength(2)
  })

  it('list only returns chats of the given project', () => {
    const { projects, chatsNamed } = createServices()
    const project = projects.add(demoPath)
    const otherProject = projects.add(otherPath)

    chatsNamed(() => 'Chat A').create(project.id)
    chatsNamed(() => 'Chat B').create(otherProject.id)

    const chats = chatsNamed(() => 'unused')
    expect(chats.list(project.id).map((chat) => chat.name)).toEqual(['[Chat A]'])
    expect(chats.list(otherProject.id).map((chat) => chat.name)).toEqual(['[Chat B]'])
  })

  it('rejects creating a chat under a missing project', () => {
    const { chats } = createServices()
    expectAppError(() => chats.create('missing-project'), 'not_found')
  })

  it('removing a project cascades to its chats (service level)', () => {
    const { projects, chats, chatsNamed } = createServices()
    const project = projects.add(demoPath)
    const otherProject = projects.add(otherPath)
    const first = chatsNamed(() => 'Chat A').create(project.id)
    chatsNamed(() => 'Chat B').create(project.id)
    const kept = chatsNamed(() => 'Chat C').create(otherProject.id)

    projects.remove(project.id)

    expect(chats.list(project.id)).toEqual([])
    expect(chats.get(first.id)).toBeNull()
    // Chats of other projects are untouched.
    expect(chats.get(kept.id)).toEqual(kept)
  })

  it('remove deletes exactly the given chat and is idempotent', () => {
    const { projects, chats, chatsNamed } = createServices()
    const project = projects.add(demoPath)
    const first = chatsNamed(() => 'Chat A').create(project.id)
    const second = chatsNamed(() => 'Chat B').create(project.id)

    chats.remove(first.id)
    expect(chats.get(first.id)).toBeNull()
    expect(chats.list(project.id)).toEqual([second])

    // Exit races: a repeated remove (or an unknown id) never throws.
    expect(() => chats.remove(first.id)).not.toThrow()
    expect(() => chats.remove('ghost-chat')).not.toThrow()
    expect(chats.list(project.id)).toEqual([second])
  })

  it('get returns null for an unknown id', () => {
    const { chats } = createServices()
    expect(chats.get('missing-chat')).toBeNull()
  })
})
