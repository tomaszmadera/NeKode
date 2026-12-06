import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import workRecordAdapter from '../adapters/task-progress-nekode-work-record/adapter.cjs'
import { seedDemo } from './seed-demo.mjs'

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'nekode-demo-test-'))
  const db = new DatabaseSync(':memory:')
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, path TEXT UNIQUE NOT NULL,
      path_identity TEXT UNIQUE NOT NULL, runtime_label TEXT, created_at TEXT NOT NULL);
    CREATE TABLE chats (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id),
      name TEXT NOT NULL, created_at TEXT NOT NULL, task_ref TEXT, agent_name TEXT);
    CREATE TABLE app_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `)
  t.after(() => {
    db.close()
    rmSync(root, { recursive: true, force: true })
  })
  return { db, root }
}

function existingAtlasDemo(db, root) {
  const directory = join(root, 'Atlas Web')
  db.prepare('INSERT INTO projects VALUES (?, ?, ?, ?, NULL, ?)').run(
    'demo-atlas',
    'Atlas Web',
    directory,
    directory,
    'now',
  )
  db.prepare('INSERT INTO chats VALUES (?, ?, ?, ?, NULL, NULL)').run(
    'demo-atlas-1',
    'demo-atlas',
    'My edited session',
    'now',
  )
  db.prepare('INSERT INTO app_state VALUES (?, ?)').run('dev.demo.version', '1')
  return directory
}

test('seeds usable project directories, sessions, and a restored selection once', (t) => {
  const { db, root } = fixture(t)
  assert.equal(seedDemo(db, root), true)
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM projects').get().count, 3)
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM chats').get().count, 5)
  assert.equal(
    db.prepare("SELECT COUNT(*) AS count FROM chats WHERE project_id = 'demo-empty'").get().count,
    0,
  )
  assert.equal(
    db.prepare("SELECT value FROM app_state WHERE key = 'selection.chatId'").get().value,
    'demo-atlas-1',
  )
  assert.match(readFileSync(join(root, 'Atlas Web', 'README.md'), 'utf8'), /Atlas Web/)
  assert.equal(
    db.prepare("SELECT task_ref FROM chats WHERE id = 'demo-atlas-1'").get().task_ref,
    'DEMO-1',
  )

  db.prepare("UPDATE chats SET name = 'My edited session' WHERE id = 'demo-atlas-1'").run()
  writeFileSync(join(root, 'Atlas Web', 'README.md'), 'My edited project')
  db.prepare("DELETE FROM chats WHERE id = 'demo-orbit-2'").run()
  assert.equal(seedDemo(db, root), false)
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM chats').get().count, 4)
  assert.equal(
    db.prepare("SELECT name FROM chats WHERE id = 'demo-atlas-1'").get().name,
    'My edited session',
  )
  assert.equal(readFileSync(join(root, 'Atlas Web', 'README.md'), 'utf8'), 'My edited project')
})

test('upgrades the existing demo session with progress readable by the bundled adapter', (t) => {
  const { db, root } = fixture(t)
  const directory = existingAtlasDemo(db, root)
  db.prepare('INSERT INTO app_state VALUES (?, ?)').run('selection.chatId', 'other-session')

  assert.equal(seedDemo(db, root), true)
  const chat = db.prepare("SELECT name, task_ref FROM chats WHERE id = 'demo-atlas-1'").get()
  assert.equal(chat.name, 'My edited session')
  const state = db.prepare('SELECT value FROM app_state WHERE key = ?')
  assert.equal(state.get('selection.chatId').value, 'other-session')
  assert.equal(state.get('project.taskProgressAdapter:demo-atlas').value, 'nekode-work-record')
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM projects').get().count, 1)

  const snapshot = workRecordAdapter.handle({
    protocolVersion: 1,
    action: 'snapshot',
    project: { root: directory, environment: 'local' },
    config: {},
  })
  const task = snapshot.tasks.find((record) => record.ref === chat.task_ref)
  assert.equal(task.recordState, 'valid')
  assert.equal(task.state, 'active')
  const steps = task.phases.flatMap((phase) => phase.steps)
  assert.equal(steps.length, 8)
  assert.equal(steps.filter((step) => step.done).length, 3)
  assert.equal(steps[3].id, task.currentStepId)

  const recordPath = join(directory, 'work', chat.task_ref, 'progress.md')
  writeFileSync(recordPath, 'My edited record')
  assert.equal(seedDemo(db, root), false)
  assert.equal(readFileSync(recordPath, 'utf8'), 'My edited record')
})

test('keeps an existing progress adapter and session task reference on upgrade', (t) => {
  const { db, root } = fixture(t)
  existingAtlasDemo(db, root)
  db.prepare('INSERT INTO app_state VALUES (?, ?)').run(
    'project.taskProgressAdapter:demo-atlas',
    'my-adapter',
  )
  db.prepare("UPDATE chats SET task_ref = 'MY-1' WHERE id = 'demo-atlas-1'").run()

  seedDemo(db, root)
  assert.equal(
    db
      .prepare('SELECT value FROM app_state WHERE key = ?')
      .get('project.taskProgressAdapter:demo-atlas').value,
    'my-adapter',
  )
  assert.equal(
    db.prepare("SELECT task_ref FROM chats WHERE id = 'demo-atlas-1'").get().task_ref,
    'MY-1',
  )
})

test('keeps existing workspace settings', (t) => {
  const { db, root } = fixture(t)
  db.prepare('INSERT INTO app_state VALUES (?, ?)').run('region.left.width', '410')
  db.prepare('INSERT INTO app_state VALUES (?, ?)').run('selection.projectId', 'existing-project')
  seedDemo(db, root)
  assert.equal(
    db.prepare("SELECT value FROM app_state WHERE key = 'region.left.width'").get().value,
    '410',
  )
  assert.equal(
    db.prepare("SELECT value FROM app_state WHERE key = 'selection.projectId'").get().value,
    'existing-project',
  )
  assert.equal(
    db.prepare("SELECT value FROM app_state WHERE key = 'selection.chatId'").get(),
    undefined,
  )
})

test('selects the demo when the saved selection is explicitly empty', (t) => {
  const { db, root } = fixture(t)
  db.prepare('INSERT INTO app_state VALUES (?, ?)').run('selection.projectId', '')
  db.prepare('INSERT INTO app_state VALUES (?, ?)').run('selection.chatId', '')
  seedDemo(db, root)
  assert.equal(
    db.prepare("SELECT value FROM app_state WHERE key = 'selection.projectId'").get().value,
    'demo-atlas',
  )
  assert.equal(
    db.prepare("SELECT value FROM app_state WHERE key = 'selection.chatId'").get().value,
    'demo-atlas-1',
  )
})

test('rolls back database writes when a project identity conflicts', (t) => {
  const { db, root } = fixture(t)
  db.prepare('INSERT INTO projects VALUES (?, ?, ?, ?, NULL, ?)').run(
    'demo-orbit',
    'Existing',
    '/existing',
    '/existing',
    'now',
  )
  assert.throws(() => seedDemo(db, root), /UNIQUE/)
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM projects').get().count, 1)
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM chats').get().count, 0)
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM app_state').get().count, 0)
})
