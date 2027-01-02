// Writes the fixture projects, records and profiles into the database of an isolated profile.
import fs from 'node:fs/promises'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { writeJson } from '../runner.mjs'
import { PROFILES, PROJECTS, STATES } from './fixture.mjs'

const TASK_PLUGINS = {
  'user:task-view-fixture': { enabled: true },
  'user:task-progress-example': { enabled: true },
}

/** Snapshot of the task-progress-example plugin for the records of a project. */
const snapshotOf = (records) => ({
  schemaVersion: 1,
  generatedAt: '2026-12-05T19:00:00Z',
  tasks: records.map((record) => ({
    id: record.id,
    ref: record.ref,
    title: record.title,
    state: record.state,
    location: record.archived ? 'archived' : 'live',
    recordState: record.error ? 'invalid' : 'valid',
    ...(record.error ? { errors: [record.error] } : {}),
    phases: record.error
      ? []
      : [
          {
            name: 'Steps',
            steps: record.steps.map((label, i) => ({
              id: String(i + 1),
              label,
              shortLabel: record.short[i],
              done: i < record.done,
            })),
          },
        ],
    ...(record.state === 'completed' || record.error
      ? {}
      : { currentStepId: String(record.done + 1) }),
    ...(record.next ? { nextAction: record.next } : {}),
    ...(record.blockers ? { blockers: record.blockers } : {}),
    path: record.path,
    updatedAt: record.modified,
  })),
})

/** Writes the fixture into a new profile; `extra` adds the plugins and the app state of another capture. */
export async function seed({ evaluate, retry, stop, scripts }, run, extra) {
  await retry(
    () => evaluate(run, () => Boolean(document.querySelector('[data-testid="project-list"]'))),
    'empty project list',
  )
  const database = new DatabaseSync(path.join(run.data, 'nekode.db'))
  const insertState = database.prepare(
    'INSERT INTO app_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  )
  const setState = (key, value) =>
    insertState.run(key, typeof value === 'string' ? value : JSON.stringify(value))
  try {
    database.exec('PRAGMA busy_timeout = 5000;')
    for (const project of PROJECTS) {
      const directory = path.join(run.data, 'projects', project.id)
      await fs.mkdir(path.join(directory, '.nekode'), { recursive: true })
      const { tasks, records } = project
      await writeJson(
        path.join(directory, '.nekode', 'board.json'),
        tasks
          ? {
              states: STATES,
              items: tasks.map(({ comments: _, parent, stateId, ...task }) => {
                const { name, group } = STATES.find(({ id }) => id === stateId)
                return {
                  ...task,
                  id: task.ref,
                  stateId,
                  stateName: name,
                  stateGroup: group,
                  assignee: null,
                  url: `https://plane.example.com/harness/${task.ref}`,
                  updatedAt: '2026-12-05T18:47:00Z',
                  parentId: parent || null,
                }
              }),
              comments: Object.fromEntries(
                tasks.map(({ ref, comments }) => [
                  ref,
                  comments.map(({ author, at, text }, i) => ({
                    id: `${ref}-${i}`,
                    author,
                    text,
                    createdAt: at,
                  })),
                ]),
              ),
            }
          : { error: 'plane.example.com did not respond.' },
      )
      if (records) {
        for (const record of records) {
          const file = path.join(directory, record.path)
          await fs.mkdir(path.dirname(file), { recursive: true })
          await fs.writeFile(file, `# ${record.title}\n`)
          await fs.utimes(file, new Date(record.modified), new Date(record.modified))
        }
        await writeJson(path.join(directory, '.nekode', 'records.json'), {
          success: true,
          tasks: records
            .filter(({ state }) => state !== 'completed')
            .map(({ id, title, path: file, state, next }) => ({
              id,
              title,
              path: path.join(directory, file),
              status: state,
              ...(next ? { next_action: next } : {}),
            })),
        })
        await writeJson(path.join(directory, '.nekode', 'task-progress.json'), snapshotOf(records))
        setState(`project.resumeTemplate:${project.id}`, 'fixture')
      }
      database
        .prepare(
          'INSERT INTO projects (id, name, path, path_identity, runtime_label, created_at) VALUES (?, ?, ?, ?, NULL, ?)',
        )
        .run(
          project.id,
          project.name,
          directory,
          process.platform === 'win32' ? directory.toLowerCase() : directory,
          '2026-01-01T00:00:00Z',
        )
      if (tasks !== undefined) {
        setState(`project.kanbanAdapter:${project.id}`, 'task-view-fixture')
        setState(`project.taskProgressAdapter:${project.id}`, 'task-progress-example')
        setState(`project.taskProgressConfig:${project.id}`, { path: '.nekode/task-progress.json' })
      }
      if (project.profiles)
        setState(`project.agentSelection:${project.id}`, {
          version: 1,
          selectedIds: PROFILES.map(({ id }) => id),
          defaultId: PROFILES[0].id,
        })
      database
        .prepare(
          'INSERT INTO chats (id, project_id, name, created_at, task_ref, agent_name, custom_name, hidden) VALUES (?, ?, ?, ?, NULL, NULL, ?, 0)',
        )
        .run(`${project.id}-shell`, project.id, 'Terminal', '2026-01-01T00:00:00Z', 'Terminal')
    }
    setState('agents.library', {
      version: 1,
      profiles: PROFILES.map((profile) => ({ ...profile, args: ['{prompt}'] })),
    })
    setState('resume.sources', {
      revision: 1,
      templates: [
        {
          id: 'fixture',
          revision: 1,
          name: 'Fixture',
          source: {
            kind: 'command',
            protocol: 'generic',
            executable: 'node',
            args: [path.join(scripts, 'tasks', 'records.mjs')],
          },
        },
      ],
    })
    setState('plugins.state', { ...TASK_PLUGINS, ...extra?.plugins })
    for (const [key, value] of Object.entries(extra?.state ?? {})) setState(key, value)
    setState('region.left.width', '264')
    setState('selection.projectId', PROJECTS[0].id)
  } finally {
    database.close()
  }
  // The services read their state at start, so the seeded profile needs a new process.
  await stop(run)
}
