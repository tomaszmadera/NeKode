import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath, pathToFileURL } from 'node:url'

const markerKey = 'dev.demo.version'
const demoVersion = '2'
const atlasProjectId = 'demo-atlas'
const alignmentChatId = 'demo-atlas-1'
const alignmentRef = 'DEMO-1'

/** Apply each demo version once, keeping later edits and existing workspace settings. */
export function seedDemo(db, projectRoot) {
  const state = db.prepare('SELECT value FROM app_state WHERE key = ?')
  const insertState = db.prepare(
    'INSERT INTO app_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING',
  )
  const version = () => state.get(markerKey)?.value
  const existingVersion = version()
  if (existingVersion !== undefined && existingVersion !== '1') return false

  db.exec('BEGIN IMMEDIATE')
  try {
    const previousVersion = version()
    if (previousVersion !== undefined && previousVersion !== '1') {
      db.exec('ROLLBACK')
      return false
    }
    if (previousVersion === undefined) seedProjects(db, projectRoot, state, insertState)
    seedStepProgress(db, resolve(projectRoot, 'Atlas Web'), state, insertState)
    db.prepare(
      'INSERT INTO app_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    ).run(markerKey, demoVersion)
    db.exec('COMMIT')
    return true
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

function seedProjects(db, projectRoot, state, insertState) {
  const insertProject = db.prepare(
    'INSERT INTO projects (id, name, path, path_identity, runtime_label, created_at) VALUES (?, ?, ?, ?, NULL, ?)',
  )
  const insertChat = db.prepare(
    'INSERT INTO chats (id, project_id, name, created_at, task_ref, agent_name) VALUES (?, ?, ?, ?, NULL, NULL)',
  )
  const projects = [
    {
      id: atlasProjectId,
      name: 'Atlas Web',
      color: '#5AA9FF',
      sessions: ['UI alignment', 'Component review', 'A longer session name to check truncation'],
    },
    {
      id: 'demo-orbit',
      name: 'Orbit API',
      color: '#4ADE80',
      sessions: ['API development', 'Integration tests'],
    },
    { id: 'demo-empty', name: 'Empty Playground', color: '#F59E0B', sessions: [] },
  ]
  const createdAt = new Date().toISOString()

  for (const project of projects) {
    const directory = resolve(projectRoot, project.name)
    mkdirSync(directory, { recursive: true })
    const readme = join(directory, 'README.md')
    if (!existsSync(readme)) {
      writeFileSync(readme, `# ${project.name}\n\nLocal demo project for NeKode UI testing.\n`, {
        flag: 'wx',
      })
    }
    const identity = process.platform === 'win32' ? directory.toLowerCase() : directory
    insertProject.run(project.id, project.name, directory, identity, createdAt)
    project.sessions.forEach((name, index) => {
      const shell = process.platform === 'win32' ? 'PS5' : 'sh'
      insertChat.run(`${project.id}-${index + 1}`, project.id, `[${shell}] ${name}`, createdAt)
    })
    insertState.run(`project.color:${project.id}`, project.color)
  }
  if (!state.get('selection.projectId')?.value && !state.get('selection.chatId')?.value) {
    const select = db.prepare(
      'INSERT INTO app_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    )
    select.run('selection.projectId', atlasProjectId)
    select.run('selection.chatId', alignmentChatId)
  }
  insertState.run('projects.showIcons', '1')
  insertState.run('projects.namesUppercase', '1')
  insertState.run('region.left.width', '320')
}

function seedStepProgress(db, directory, state, insertState) {
  const project = db.prepare('SELECT path FROM projects WHERE id = ?').get(atlasProjectId)
  const chat = db
    .prepare('SELECT task_ref FROM chats WHERE id = ? AND project_id = ?')
    .get(alignmentChatId, atlasProjectId)
  const adapterKey = `project.taskProgressAdapter:${atlasProjectId}`
  const configKey = `project.taskProgressConfig:${atlasProjectId}`
  if (project?.path !== directory || chat?.task_ref !== null) return
  // Clearing an adapter in Project Settings keeps its saved configuration.
  if (state.get(adapterKey) || state.get(configKey)) return

  const recordDirectory = join(directory, 'work', alignmentRef)
  const recordPath = join(recordDirectory, 'progress.md')
  if (!existsSync(recordPath)) {
    const record = {
      schemaVersion: 1,
      title: 'Align the dashboard UI',
      status: 'active',
      phases: [
        {
          name: 'Preparation',
          steps: [
            { id: '1.1', label: 'Review the layout', done: true },
            { id: '1.2', label: 'Agree on spacing', done: true },
          ],
        },
        {
          name: 'Implementation',
          steps: [
            { id: '2.1', label: 'Update the toolbar', done: true },
            { id: '2.2', label: 'Align the cards', done: false },
            { id: '2.3', label: 'Adjust the empty state', done: false },
          ],
        },
        {
          name: 'Verification',
          steps: [
            { id: '3.1', label: 'Check the narrow layout', done: false },
            { id: '3.2', label: 'Test keyboard navigation', done: false },
            { id: '3.3', label: 'Review the result', done: false },
          ],
        },
      ],
      currentStepId: '2.2',
      nextAction: 'Align the dashboard cards and check the narrow layout.',
    }
    mkdirSync(recordDirectory, { recursive: true })
    writeFileSync(
      recordPath,
      `# ${record.title}\n\nSample work record for the Atlas Web demo session.\n\n\`\`\`nekode-state\n${JSON.stringify(record, null, 2)}\n\`\`\`\n`,
      { flag: 'wx' },
    )
  }
  db.prepare('UPDATE chats SET task_ref = ? WHERE id = ?').run(alignmentRef, alignmentChatId)
  insertState.run(adapterKey, 'nekode-work-record')
}

function main() {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const profile = join(repoRoot, 'tmp', 'dev-user-data')
  const dbPath = join(profile, 'nekode.db')
  const runState = join(repoRoot, 'tmp', 'nekode-run.json')
  if (existsSync(runState)) {
    const { rootPid } = JSON.parse(readFileSync(runState, 'utf8').replace(/^\uFEFF/, ''))
    let active = false
    try {
      process.kill(rootPid, 0)
      active = true
    } catch (error) {
      if (error.code !== 'ESRCH') throw error
    }
    if (active) throw new Error('Stop the dev run with scripts/stop.ps1 before seeding the demo.')
  }
  if (!existsSync(dbPath)) {
    throw new Error(
      'Start scripts/start.ps1 once to initialize the dev profile, then stop it and run demo:seed.',
    )
  }
  const db = new DatabaseSync(dbPath)
  try {
    db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;')
    const added = seedDemo(db, join(repoRoot, 'tmp', 'demo-projects'))
    console.log(
      added
        ? 'Demo initialized or updated. Look for Step progress in Atlas Web / UI alignment.'
        : 'Demo already initialized; existing data kept.',
    )
    console.log(`Profile: ${profile}`)
  } finally {
    db.close()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main()
