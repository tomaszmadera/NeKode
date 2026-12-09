import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  promises as nodeFs,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ActionInput } from '@shared/ipc-contract'
import { AppError } from '@shared/ipc-error'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openDatabase } from '../db/connection'
import { runMigrations } from '../db/migrations'
import { projectPathIdentity } from '../db/project-identity'
import { ActionFileStore, actionTrustDigest } from './action-file'
import { ActionService } from './action-service'

// Write side of file actions (project-actions-file spec Behaviour 2, 13-17,
// Errors, Acceptance criteria 7-9). Real temp directories stand in for
// project roots; a SQLite trigger stands in for a failing database step.

const CONFLICT = 'The action file changed. Reload and try again.'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

let root: string
let outside: string

const file = (): string => join(root, '.nekode', 'actions.json')

function writeActions(actions: unknown[], revision = 1): string {
  mkdirSync(join(root, '.nekode'), { recursive: true })
  const text = `${JSON.stringify({ schemaVersion: 1, revision, actions }, null, 2)}\n`
  writeFileSync(file(), text, 'utf8')
  return text
}

function readDocument(): { schemaVersion: number; revision: number; actions: unknown[] } {
  return JSON.parse(readFileSync(file(), 'utf8'))
}

const dev = {
  id: 'dev',
  title: 'Dev server',
  command: 'pnpm dev',
  runMode: 'bottom-terminal',
  cwd: null,
  icon: null,
  group: null,
  confirm: false,
  sortOrder: 0,
}

function input(overrides: Partial<ActionInput> = {}): ActionInput {
  return {
    scope: 'project',
    projectId: 'p1',
    title: 'Test',
    icon: null,
    group: null,
    command: 'pnpm test',
    cwd: null,
    runMode: 'bottom-terminal',
    confirm: false,
    sortOrder: 1,
    ...overrides,
  }
}

function addProject(db: ReturnType<typeof openDatabase>, id: string, path: string): void {
  db.prepare(
    'INSERT INTO projects (id, name, path, path_identity, runtime_label, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(id, id, path, projectPathIdentity(path, process.platform), null, '2026-12-08T00:00:00Z')
}

function setup() {
  const db = openDatabase(':memory:')
  runMigrations(db)
  addProject(db, 'p1', root)
  const service = new ActionService({
    db,
    startBackground: vi.fn(() => ({ stop: vi.fn() })),
    createChat: vi.fn(),
    createTerminal: vi.fn(),
    createBottomTabId: (projectId: string) => `bottom:${projectId}:tab`,
    isDirectory: () => true,
    now: () => new Date('2026-12-08T10:00:00Z'),
  })
  return { db, service }
}

async function rejection(promise: Promise<unknown>): Promise<AppError> {
  try {
    await promise
  } catch (error) {
    if (error instanceof AppError) return error
    throw error
  }
  throw new Error('expected a rejection')
}

function databaseActionIds(db: ReturnType<typeof openDatabase>): string[] {
  return (db.prepare('SELECT id FROM actions ORDER BY id').all() as Array<{ id: string }>).map(
    (row) => row.id,
  )
}

function failDatabaseDeletes(db: ReturnType<typeof openDatabase>): void {
  db.exec(
    "CREATE TRIGGER fail_delete BEFORE DELETE ON actions BEGIN SELECT RAISE(ABORT, 'delete refused'); END",
  )
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'nekode-file-write-'))
  outside = mkdtempSync(join(tmpdir(), 'nekode-file-write-out-'))
})
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
  rmSync(outside, { recursive: true, force: true })
})

describe('ActionService file actions: create, edit, delete', () => {
  it('creates a project action in the existing file, trusted, with an incremented revision', async () => {
    writeActions([dev], 3)
    const { db, service } = setup()
    try {
      const created = await service.add(input({ cwd: 'web', group: ' Tools ' }), 3)
      expect(created).toMatchObject({
        source: 'file',
        scope: 'project',
        projectId: 'p1',
        title: 'Test',
        command: 'pnpm test',
        cwd: 'web',
        group: 'Tools',
        fileRevision: 4,
        trusted: true,
      })
      const fileId = created.id.slice('file:p1:'.length)
      expect(fileId).toMatch(UUID)
      const document = readDocument()
      expect(document.revision).toBe(4)
      expect(document.actions).toEqual([
        dev,
        {
          id: fileId,
          title: 'Test',
          command: 'pnpm test',
          runMode: 'bottom-terminal',
          cwd: 'web',
          icon: null,
          group: 'Tools',
          confirm: false,
          sortOrder: 1,
        },
      ])
      expect(databaseActionIds(db)).toEqual([])
      // The command the user wrote runs without the trust dialog (AC7).
      expect((await service.run(created.id, 'p1', false)).status).toBe('success')
      // No temp file is left next to the document.
      expect(readdirSync(join(root, '.nekode'))).toEqual(['actions.json'])
    } finally {
      db.close()
    }
  })

  it('creates a project action in the database while the project has no file', async () => {
    const { db, service } = setup()
    try {
      const created = await service.add(input({ cwd: root }), undefined)
      expect(created.source).toBe('database')
      expect(databaseActionIds(db)).toEqual([created.id])
      expect(existsSync(join(root, '.nekode'))).toBe(false)
      // A renderer that believed a file existed is stale.
      expect(await rejection(service.add(input(), 1))).toMatchObject({
        code: 'conflict',
        message: CONFLICT,
      })
      // A database action keeps the absolute working directory rule.
      expect((await rejection(service.add(input({ cwd: 'web' }), undefined))).code).toBe(
        'validation',
      )
    } finally {
      db.close()
    }
  })

  it('refuses a create with a stale or missing revision and leaves the file byte-identical', async () => {
    const text = writeActions([dev], 2)
    const { db, service } = setup()
    try {
      for (const revision of [1, undefined]) {
        expect(await rejection(service.add(input(), revision))).toMatchObject({
          code: 'conflict',
          message: CONFLICT,
        })
      }
      expect(readFileSync(file(), 'utf8')).toBe(text)
      expect(databaseActionIds(db)).toEqual([])
    } finally {
      db.close()
    }
  })

  it('refuses a cwd the file cannot hold, before writing', async () => {
    const text = writeActions([dev], 1)
    const { db, service } = setup()
    try {
      expect((await rejection(service.add(input({ cwd: 'a\\b' }), 1))).code).toBe('validation')
      expect(readFileSync(file(), 'utf8')).toBe(text)
    } finally {
      db.close()
    }
  })

  it('edits a file action in place, keeps its id and trusts the saved command', async () => {
    writeActions([dev, { ...dev, id: 'lint', title: 'Lint', command: 'pnpm lint' }], 5)
    const { db, service } = setup()
    try {
      const saved = await service.edit(
        'file:p1:dev',
        input({ title: 'Dev', command: 'pnpm dev --host', runMode: 'background', sortOrder: 0 }),
        5,
      )
      expect(saved).toMatchObject({
        id: 'file:p1:dev',
        source: 'file',
        fileRevision: 6,
        trusted: true,
      })
      const document = readDocument()
      expect(document.revision).toBe(6)
      expect(document.actions[0]).toEqual({
        ...dev,
        title: 'Dev',
        command: 'pnpm dev --host',
        runMode: 'background',
      })
      expect(document.actions[1]).toMatchObject({ id: 'lint' })
      expect(db.prepare('SELECT action_id, digest FROM action_trust').all()).toEqual([
        {
          action_id: 'dev',
          digest: actionTrustDigest({
            command: 'pnpm dev --host',
            cwd: null,
            runMode: 'background',
          }),
        },
      ])
      expect((await service.run('file:p1:dev', 'p1', false)).status).toBe('running')
    } finally {
      db.close()
    }
  })

  it('refuses an edit after the file changed on disk and leaves it unchanged (AC8)', async () => {
    const text = writeActions([dev], 7)
    const { db, service } = setup()
    try {
      expect(await rejection(service.edit('file:p1:dev', input(), 6))).toMatchObject({
        code: 'conflict',
        message: CONFLICT,
      })
      expect(readFileSync(file(), 'utf8')).toBe(text)
      expect(db.prepare('SELECT COUNT(*) AS c FROM action_trust').get()).toEqual({ c: 0 })
    } finally {
      db.close()
    }
  })

  it('keeps a file action in its project and needs the revision for a file write', async () => {
    const text = writeActions([dev], 1)
    const { db, service } = setup()
    try {
      addProject(db, 'p2', outside)
      for (const moved of [
        input({ scope: 'global', projectId: null }),
        input({ projectId: 'p2' }),
      ]) {
        expect(await rejection(service.edit('file:p1:dev', moved, 1))).toMatchObject({
          code: 'validation',
          message: 'An action stored in .nekode/actions.json stays in its project.',
        })
      }
      expect((await rejection(service.edit('file:p1:dev', input(), undefined))).code).toBe(
        'validation_error',
      )
      expect((await rejection(service.remove('file:p1:dev', undefined))).code).toBe(
        'validation_error',
      )
      expect(readFileSync(file(), 'utf8')).toBe(text)
    } finally {
      db.close()
    }
  })

  it('deletes a file action from the file and forgets its trust', async () => {
    writeActions([dev, { ...dev, id: 'lint' }], 2)
    const { db, service } = setup()
    try {
      await service.trust(
        'file:p1:dev',
        actionTrustDigest({ command: 'pnpm dev', cwd: null, runMode: 'bottom-terminal' }),
      )
      expect(await rejection(service.remove('file:p1:dev', 1))).toMatchObject({
        code: 'conflict',
      })
      await service.remove('file:p1:dev', 2)
      const document = readDocument()
      expect(document.revision).toBe(3)
      expect(document.actions).toEqual([{ ...dev, id: 'lint' }])
      expect(db.prepare('SELECT COUNT(*) AS c FROM action_trust').get()).toEqual({ c: 0 })
      expect((await rejection(service.remove('file:p1:dev', 3))).code).toBe('not_found')
    } finally {
      db.close()
    }
  })

  it('routes database ids to the database as before', async () => {
    writeActions([], 1)
    const { db, service } = setup()
    try {
      const global = await service.add(input({ scope: 'global', projectId: null }), undefined)
      expect(global.source).toBe('database')
      const edited = await service.edit(
        global.id,
        { ...input(), scope: 'global', projectId: null, title: 'G' },
        undefined,
      )
      expect(edited).toMatchObject({ source: 'database', title: 'G' })
      await service.remove(global.id, undefined)
      expect(databaseActionIds(db)).toEqual([])
      expect(readDocument().revision).toBe(1)
    } finally {
      db.close()
    }
  })
})

describe('ActionService: create the actions file', () => {
  it('creates an empty document once and never overwrites it', async () => {
    const { db, service } = setup()
    try {
      await service.createFile('p1')
      const text = readFileSync(file(), 'utf8')
      expect(text).toBe('{\n  "schemaVersion": 1,\n  "revision": 1,\n  "actions": []\n}\n')
      writeActions([dev], 4)
      const existing = readFileSync(file(), 'utf8')
      expect(await rejection(service.createFile('p1'))).toMatchObject({
        code: 'conflict',
        message: CONFLICT,
      })
      expect(readFileSync(file(), 'utf8')).toBe(existing)
    } finally {
      db.close()
    }
  })

  it('refuses SSH projects', async () => {
    const { db, service } = setup()
    try {
      addProject(db, 'ssh', 'ssh://dev@example.com/srv/app')
      expect((await rejection(service.createFile('ssh'))).code).toBe('unsupported')
      expect((await rejection(service.moveToFile('ssh'))).code).toBe('unsupported')
    } finally {
      db.close()
    }
  })
})

describe('ActionService: move actions to the file', () => {
  function seed(service: ActionService, overrides: Partial<ActionInput>): string {
    return service.create(input(overrides)).id
  }

  it('moves every database action of the project, keeps ids and trusts them (AC9)', async () => {
    const { db, service } = setup()
    try {
      addProject(db, 'p2', outside)
      const build = seed(service, { title: 'Build', command: 'make', sortOrder: 0 })
      const web = seed(service, {
        title: 'Web',
        cwd: join(root, 'web'),
        group: 'Dev',
        sortOrder: 1,
      })
      const top = seed(service, { title: 'Top', cwd: root, runMode: 'background', sortOrder: 2 })
      const far = seed(service, { title: 'Far', cwd: outside, sortOrder: 3 })
      const other = seed(service, { projectId: 'p2', title: 'Other' })
      const global = seed(service, { scope: 'global', projectId: null, title: 'Global' })

      await service.moveToFile('p1')

      expect(databaseActionIds(db)).toEqual([other, global].sort())
      const document = readDocument()
      expect(document.revision).toBe(1)
      expect(document.actions).toEqual([
        { ...dev, id: build, title: 'Build', command: 'make', runMode: 'bottom-terminal' },
        {
          ...dev,
          id: web,
          title: 'Web',
          command: 'pnpm test',
          cwd: 'web',
          group: 'Dev',
          sortOrder: 1,
        },
        {
          ...dev,
          id: top,
          title: 'Top',
          command: 'pnpm test',
          runMode: 'background',
          sortOrder: 2,
        },
        { ...dev, id: far, title: 'Far', command: 'pnpm test', cwd: outside, sortOrder: 3 },
      ])
      const list = await service.listAll()
      const p1 = list.actions.filter((action) => action.projectId === 'p1')
      expect(
        p1.map((action) => [action.source, action.source === 'file' && action.trusted]),
      ).toEqual([
        ['file', true],
        ['file', true],
        ['file', true],
        ['file', true],
      ])
      expect((await service.run(`file:p1:${build}`, 'p1', false)).status).toBe('success')
    } finally {
      db.close()
    }
  })

  it('appends to an existing file and gives a colliding id a new one', async () => {
    const { db, service } = setup()
    try {
      const build = seed(service, { title: 'Build' })
      writeActions([{ ...dev, id: build, title: 'Agent build' }], 2)
      await service.moveToFile('p1')
      const document = readDocument()
      expect(document.revision).toBe(3)
      const ids = (document.actions as Array<{ id: string; title: string }>).map((a) => [
        a.id === build ? 'kept' : a.id.match(UUID) ? 'new' : a.id,
        a.title,
      ])
      expect(ids).toEqual([
        ['kept', 'Agent build'],
        ['new', 'Build'],
      ])
      expect(databaseActionIds(db)).toEqual([])
    } finally {
      db.close()
    }
  })

  it('removes the created file when the database step fails', async () => {
    const { db, service } = setup()
    try {
      const build = seed(service, { title: 'Build' })
      failDatabaseDeletes(db)
      expect((await rejection(service.moveToFile('p1'))).code).not.toBe('conflict')
      expect(existsSync(join(root, '.nekode'))).toBe(false)
      expect(databaseActionIds(db)).toEqual([build])
      expect(db.prepare('SELECT COUNT(*) AS c FROM action_trust').get()).toEqual({ c: 0 })
    } finally {
      db.close()
    }
  })

  it('restores the previous file bytes when the database step fails', async () => {
    const { db, service } = setup()
    try {
      const build = seed(service, { title: 'Build' })
      const text = writeActions([dev], 4)
      failDatabaseDeletes(db)
      await rejection(service.moveToFile('p1'))
      expect(readFileSync(file(), 'utf8')).toBe(text)
      expect(readdirSync(join(root, '.nekode'))).toEqual(['actions.json'])
      expect(databaseActionIds(db)).toEqual([build])
      expect(db.prepare('SELECT COUNT(*) AS c FROM action_trust').get()).toEqual({ c: 0 })
    } finally {
      db.close()
    }
  })

  it('aborts and removes the created file when a moved row is edited during the write (review R2-2)', async () => {
    const { db, service } = setup()
    try {
      const build = seed(service, { title: 'Build' })
      const create = ActionFileStore.prototype.create
      vi.spyOn(ActionFileStore.prototype, 'create').mockImplementationOnce(async function (
        this: ActionFileStore,
        ...args: Parameters<ActionFileStore['create']>
      ) {
        const result = await create.apply(this, args)
        service.update(build, input({ title: 'Renamed', command: 'make all' }))
        return result
      })
      expect(await rejection(service.moveToFile('p1'))).toMatchObject({
        code: 'conflict',
        message: 'The actions stored in NeKode changed during the move. Reload and try again.',
      })
      expect(existsSync(join(root, '.nekode'))).toBe(false)
      expect(
        db.prepare('SELECT id, title, command FROM actions').all() as Array<{ id: string }>,
      ).toEqual([{ id: build, title: 'Renamed', command: 'make all' }])
      expect(db.prepare('SELECT COUNT(*) AS c FROM action_trust').get()).toEqual({ c: 0 })
    } finally {
      db.close()
    }
  })

  it('aborts and restores the file bytes when a database action is added during the write', async () => {
    const { db, service } = setup()
    try {
      const build = seed(service, { title: 'Build' })
      const text = writeActions([dev], 4)
      let added = ''
      const replace = ActionFileStore.prototype.replace
      vi.spyOn(ActionFileStore.prototype, 'replace').mockImplementationOnce(async function (
        this: ActionFileStore,
        ...args: Parameters<ActionFileStore['replace']>
      ) {
        await replace.apply(this, args)
        added = seed(service, { title: 'Late' })
      })
      expect((await rejection(service.moveToFile('p1'))).code).toBe('conflict')
      expect(readFileSync(file(), 'utf8')).toBe(text)
      expect(databaseActionIds(db)).toEqual([build, added].sort())
      expect(db.prepare('SELECT COUNT(*) AS c FROM action_trust').get()).toEqual({ c: 0 })
    } finally {
      db.close()
    }
  })

  it('leaves the database unchanged when the file write fails', async () => {
    const { db, service } = setup()
    try {
      const build = seed(service, { title: 'Build' })
      vi.spyOn(console, 'warn').mockImplementation(() => undefined)
      vi.spyOn(nodeFs, 'writeFile').mockRejectedValueOnce(
        Object.assign(new Error('disk full'), { code: 'ENOSPC' }),
      )
      expect(await rejection(service.moveToFile('p1'))).toMatchObject({
        code: 'unknown',
        message: 'Could not write .nekode/actions.json.',
      })
      expect(databaseActionIds(db)).toEqual([build])
      expect(existsSync(file())).toBe(false)
    } finally {
      db.close()
    }
  })

  it('refuses an invalid file and changes neither store', async () => {
    const { db, service } = setup()
    try {
      const build = seed(service, { title: 'Build' })
      const text = writeActions([{ ...dev, cwd: '../x' }], 1)
      const error = await rejection(service.moveToFile('p1'))
      expect(error.code).toBe('validation_error')
      expect(error.message).toMatch(/^The action file \.nekode\/actions\.json is not valid: /)
      expect(readFileSync(file(), 'utf8')).toBe(text)
      expect(databaseActionIds(db)).toEqual([build])
    } finally {
      db.close()
    }
  })

  it('refuses a project without database actions', async () => {
    const { db, service } = setup()
    try {
      expect((await rejection(service.moveToFile('p1'))).code).toBe('validation')
      expect(existsSync(join(root, '.nekode'))).toBe(false)
    } finally {
      db.close()
    }
  })
})
