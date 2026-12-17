'use strict'

// Agent Harness task-progress plugin logic (docs/features/task-progress-adapters/spec.md,
// "Adaptery dostarczane z aplikacją", rule 43). It discovers task.md paths and
// maps `python .agents/scripts/task-status --json` (schema_version 2) to the
// snapshot. src/index.ts serves it over JSON-RPC.

const childProcess = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

const SCRIPT = '.agents/scripts/task-status'
const TASKS_ROOT = '.agents/tasks'
const MAX_COMMAND_LINE_CHARS = 30_000
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/
class AdapterFailure extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}
const object = (value) => typeof value === 'object' && value !== null && !Array.isArray(value)
const nonblank = (value) => typeof value === 'string' && value.trim().length > 0
function shortClause(value) {
  const withoutArticle = value.trim().replace(/^(?:the|a|an)\s+/i, '')
  const clause = withoutArticle.split(/[,;:]/)[0].trim().replace(/\.+$/, '')
  if (!clause) return null
  const short = clause.split(/\s+/).slice(0, 3).join(' ')
  return short.charAt(0).toUpperCase() + short.slice(1)
}
function shortStepLabel(label, phaseName) {
  if (!nonblank(label)) return null
  const text = label.trim()
  const stage = /^Stage\s+(\d+)\b/i.exec(text)
  if (stage) {
    const parenthetical = /\(([^)]+)\)/.exec(text.slice(stage[0].length))
    if (!parenthetical) return `Stage ${stage[1]}`
    const label = parenthetical[1].trim()
    return `Stage ${stage[1]} (${label.charAt(0).toUpperCase()}${label.slice(1)})`
  }
  if (/^Inspect\s+the\s+repository\b/i.test(text)) {
    return nonblank(phaseName) ? phaseName.trim() : 'Intake'
  }
  const writeThe = /^Write\s+the\s+(.+)$/i.exec(text)
  if (writeThe) return shortClause(writeThe[1])
  if (/^(?:Obtain|Get)\s+.+?\s+approval\b/i.test(text)) return 'Approval'
  if (/^Prepare\s+closure\b/i.test(text) || /^Close\b/i.test(text)) return 'Closure'
  return null
}
function malformed(detail) {
  throw new AdapterFailure('protocol', `Invalid task-status output: ${detail}`)
}
function text(value, field, noneIsNull = true) {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') malformed(`${field} must be a string or null`)
  return value === '' || (noneIsNull && value === 'none') ? null : value
}
function choice(value, choices, field) {
  if (!choices.includes(value)) malformed(`${field} must be ${choices.join('|')}`)
  return value
}
function optionalTimestamp(value, field) {
  if (value === undefined || value === null || value === '' || value === 'none') return null
  if (typeof value !== 'string' || !ISO_UTC.test(value) || Number.isNaN(Date.parse(value))) {
    malformed(`${field} must be an ISO 8601 UTC timestamp`)
  }
  return value
}
function optionalSeconds(value, field) {
  if (value === undefined || value === null) return null
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    malformed(`${field} must be a non-negative integer or null`)
  }
  return value
}
function readFailure(error, relative) {
  const code = ['ENOENT', 'ENOTDIR', 'EBUSY'].includes(error.code) ? 'transient' : 'config'
  return new AdapterFailure(code, `Cannot read ${relative}: ${error.message}`)
}
function statIfPresent(absolute, relative) {
  try {
    return fs.lstatSync(absolute)
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw readFailure(error, relative)
  }
}
function isContainedRealPath(absolute, relative, realRoot) {
  let real
  try {
    real = fs.realpathSync(absolute)
  } catch (error) {
    throw readFailure(error, relative)
  }
  const rel = path.relative(realRoot, real)
  return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${path.sep}`)
}
function discoverTaskRecordPaths(root) {
  let realRoot
  try {
    realRoot = fs.realpathSync(root)
  } catch (error) {
    throw new AdapterFailure('config', `Cannot read project directory: ${error.message}`)
  }
  const agentsAbs = path.join(root, '.agents')
  const agentsStat = statIfPresent(agentsAbs, '.agents')
  if (
    !agentsStat ||
    agentsStat.isSymbolicLink() ||
    !agentsStat.isDirectory() ||
    !isContainedRealPath(agentsAbs, '.agents', realRoot)
  ) {
    return []
  }
  const tasksAbs = path.join(root, TASKS_ROOT)
  const tasksStat = statIfPresent(tasksAbs, TASKS_ROOT)
  if (
    !tasksStat ||
    tasksStat.isSymbolicLink() ||
    !tasksStat.isDirectory() ||
    !isContainedRealPath(tasksAbs, TASKS_ROOT, realRoot)
  ) {
    return []
  }
  const found = []
  function collect(parentRel, skipArchive) {
    let entries
    try {
      entries = fs.readdirSync(path.join(root, parentRel), { withFileTypes: true })
    } catch (error) {
      throw readFailure(error, parentRel)
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const entry of entries) {
      if (skipArchive && entry.name === 'archive') continue
      const dirRel = `${parentRel}/${entry.name}`
      const dirAbs = path.join(root, dirRel)
      const dirStat = statIfPresent(dirAbs, dirRel)
      if (
        !dirStat ||
        dirStat.isSymbolicLink() ||
        !dirStat.isDirectory() ||
        !isContainedRealPath(dirAbs, dirRel, realRoot)
      ) {
        continue
      }
      const fileRel = `${dirRel}/task.md`
      const fileAbs = path.join(root, fileRel)
      const fileStat = statIfPresent(fileAbs, fileRel)
      if (
        !fileStat ||
        fileStat.isSymbolicLink() ||
        !fileStat.isFile() ||
        !isContainedRealPath(fileAbs, fileRel, realRoot)
      ) {
        continue
      }
      found.push(fileRel)
    }
  }
  collect(TASKS_ROOT, true)
  const archiveRel = `${TASKS_ROOT}/archive`
  const archiveAbs = path.join(root, archiveRel)
  const archiveStat = statIfPresent(archiveAbs, archiveRel)
  if (
    archiveStat &&
    !archiveStat.isSymbolicLink() &&
    archiveStat.isDirectory() &&
    isContainedRealPath(archiveAbs, archiveRel, realRoot)
  ) {
    collect(archiveRel, false)
  }
  return found
}
function mapTiming(rawTiming, taskId, strict) {
  const parse = () => {
    const createdAt = optionalTimestamp(rawTiming.created, `${taskId}.timing.created`)
    const completedAt = optionalTimestamp(rawTiming.completed, `${taskId}.timing.completed`)
    const rawEntries = rawTiming.entries === undefined ? [] : rawTiming.entries
    if (!Array.isArray(rawEntries)) malformed(`${taskId}.timing.entries must be an array`)
    const entries = rawEntries.map((entry, index) => {
      const at = `${taskId}.timing.entries[${index}]`
      if (!object(entry) || !nonblank(entry.element)) {
        malformed(`${at}.element must be a non-empty string`)
      }
      const kind = choice(entry.kind, ['work', 'wait'], `${at}.kind`)
      const startedAt = optionalTimestamp(entry.started, `${at}.started`)
      const endedAt = optionalTimestamp(entry.ended, `${at}.ended`)
      const durationSeconds = optionalSeconds(entry.duration_seconds, `${at}.duration_seconds`)
      if (endedAt !== null && startedAt === null) {
        malformed(`${at}.ended requires started`)
      }
      if (durationSeconds !== null && (startedAt === null || endedAt === null)) {
        malformed(`${at}.duration_seconds requires both started and ended`)
      }
      if (startedAt !== null && endedAt !== null && Date.parse(endedAt) < Date.parse(startedAt)) {
        malformed(`${at}.ended must not be earlier than started`)
      }
      return {
        element: entry.element,
        kind,
        startedAt,
        endedAt,
        durationSeconds,
      }
    })
    const reviews = entries.filter(
      (entry) => entry.element === 'review' || entry.element.startsWith('review:'),
    ).length
    const corrections = entries.filter(
      (entry) => entry.element === 'correction' || entry.element.startsWith('correction:'),
    ).length
    const rawWorkSeconds = optionalSeconds(
      rawTiming.total_work_seconds,
      `${taskId}.timing.total_work_seconds`,
    )
    const rawWaitSeconds = optionalSeconds(
      rawTiming.total_wait_seconds,
      `${taskId}.timing.total_wait_seconds`,
    )
    const rawElapsedSeconds = optionalSeconds(
      rawTiming.total_elapsed_seconds,
      `${taskId}.timing.total_elapsed_seconds`,
    )
    const hasClosedWork = entries.some(
      (entry) => entry.kind === 'work' && entry.durationSeconds !== null,
    )
    const hasClosedWait = entries.some(
      (entry) => entry.kind === 'wait' && entry.durationSeconds !== null,
    )
    const timing =
      entries.length === 0 && createdAt === null && completedAt === null
        ? null
        : {
            entries,
            workSeconds: hasClosedWork ? rawWorkSeconds : null,
            waitSeconds: hasClosedWait ? rawWaitSeconds : null,
            elapsedSeconds: rawElapsedSeconds,
          }
    return { createdAt, completedAt, reviews, corrections, timing }
  }
  if (strict) return parse()
  try {
    return parse()
  } catch (error) {
    if (error instanceof AdapterFailure && error.code === 'protocol') {
      return { createdAt: null, completedAt: null, reviews: 0, corrections: 0, timing: null }
    }
    throw error
  }
}
function relativePath(value) {
  if (
    !nonblank(value) ||
    value.includes('\0') ||
    value.startsWith('/') ||
    value.startsWith('\\') ||
    /^[A-Za-z]:/.test(value) ||
    value.split(/[\\/]/).includes('..')
  )
    malformed('task path must be relative and stay inside the project')
  return value.replace(/\\/g, '/')
}
function containedFile(root, relative, code) {
  try {
    const absolute = path.join(root, relative)
    const real = fs.realpathSync(absolute)
    const rel = path.relative(fs.realpathSync(root), real)
    if (path.isAbsolute(rel) || rel === '..' || rel.startsWith(`..${path.sep}`)) {
      throw new AdapterFailure(code, `${relative} resolves outside the project`)
    }
    const stat = fs.statSync(real)
    if (!stat.isFile()) throw new AdapterFailure(code, `${relative} is not a file`)
    return stat
  } catch (error) {
    if (error instanceof AdapterFailure) throw error
    const missing = ['ENOENT', 'ENOTDIR', 'EBUSY'].includes(error.code)
    throw new AdapterFailure(
      code === 'runtime' ? code : missing ? 'transient' : 'config',
      `Cannot read ${relative}: ${error.message}${code === 'runtime' ? '; install or restore Agent Harness in this project' : ''}`,
    )
  }
}

function mapSnapshot(source, root) {
  if (!object(source)) malformed('expected one JSON object')
  if (source.schema_version !== 2) {
    throw new AdapterFailure(
      'unsupported_source',
      'Unsupported task-status schema_version; expected 2',
    )
  }
  if (!Array.isArray(source.tasks)) malformed('tasks must be an array')
  const ids = new Set()
  const tasks = source.tasks.map((task) => {
    if (!object(task)) malformed('task must be an object')
    if (!nonblank(task.id) || task.id.length > 120) malformed('task id must have 1-120 characters')
    if (ids.has(task.id)) malformed(`duplicate task id: ${task.id}`)
    ids.add(task.id)
    const state = choice(task.status, ['active', 'blocked', 'completed'], `${task.id}.status`)
    const recordState = choice(
      task.record_state,
      ['valid', 'invalid', 'unsupported'],
      `${task.id}.record_state`,
    )
    if (!Array.isArray(task.errors) || task.errors.some((error) => typeof error !== 'string')) {
      malformed(`${task.id}.errors must be an array of strings`)
    }
    if (!Array.isArray(task.phases)) malformed(`${task.id}.phases must be an array`)
    const steps = new Map()
    const phases = task.phases.map((phase) => {
      if (
        !object(phase) ||
        !Number.isInteger(phase.number) ||
        phase.number < 0 ||
        typeof phase.name !== 'string' ||
        !Array.isArray(phase.steps)
      ) {
        malformed(`${task.id} has a malformed phase`)
      }
      return {
        number: phase.number,
        name: phase.name,
        steps: phase.steps.map((step) => {
          if (
            !object(step) ||
            !nonblank(step.id) ||
            typeof step.label !== 'string' ||
            typeof step.checked !== 'boolean'
          ) {
            malformed(`${task.id} has a malformed step`)
          }
          if (steps.has(step.id)) malformed(`${task.id} repeats step id ${step.id}`)
          steps.set(step.id, step.label)
          const shortLabel = shortStepLabel(step.label, phase.name)
          return shortLabel === null
            ? { id: step.id, label: step.label, done: step.checked }
            : { id: step.id, label: step.label, shortLabel, done: step.checked }
        }),
      }
    })
    // task-status reports empty optional metadata for identity-only unsupported records.
    const rawCurrentStepId = text(task.current_step, `${task.id}.current_step`)
    let currentStepId = rawCurrentStepId
    if (currentStepId !== null && !steps.has(currentStepId)) {
      if (recordState === 'valid') malformed(`${task.id}.current_step names no step`)
      currentStepId = null
    }
    if (!object(task.timing) || !Array.isArray(task.timing.checkpoints))
      malformed(`${task.id}.timing.checkpoints must be an array`)
    const checkpoints = task.timing.checkpoints.map((checkpoint) => {
      if (
        !object(checkpoint) ||
        !nonblank(checkpoint.step) ||
        typeof checkpoint.completed !== 'string' ||
        !ISO_UTC.test(checkpoint.completed) ||
        Number.isNaN(Date.parse(checkpoint.completed))
      ) {
        malformed(`${task.id} has a malformed checkpoint`)
      }
      return { stepId: checkpoint.step, completedAt: checkpoint.completed }
    })
    const mappedTiming = mapTiming(task.timing, task.id, recordState === 'valid')
    const relative = relativePath(task.path)
    const stat = containedFile(root, relative, 'protocol')
    return {
      id: task.id,
      ref: task.id,
      title: text(task.title, `${task.id}.title`, false),
      state,
      location: relative.includes('.agents/tasks/archive/') ? 'archived' : 'live',
      recordState,
      errors: task.errors,
      activity:
        task.activity === undefined || task.activity === null
          ? null
          : choice(task.activity, ['working', 'waiting', 'idle'], `${task.id}.activity`),
      phases,
      currentStepId,
      currentLabel: steps.get(currentStepId)?.slice(0, 40) ?? null,
      nextAction: text(task.next_action, `${task.id}.next_action`),
      blockers: text(task.blockers, `${task.id}.blockers`),
      updatedAt: stat.mtime.toISOString(),
      createdAt: mappedTiming.createdAt,
      completedAt: mappedTiming.completedAt,
      corrections: mappedTiming.corrections,
      reviews: mappedTiming.reviews,
      checkpoints,
      timing: mappedTiming.timing,
      path: relative,
    }
  })
  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    tasks,
    watch: [{ path: '.agents/tasks', recursive: true }],
  }
}

const STDOUT_LIMIT_BYTES = 10 * 1024 * 1024
const TASK_STATUS_TIMEOUT_MS = 10_000

/** Ends a request's task-status process tree; the plugin process keeps running. */
function killTree(child) {
  if (child.pid === undefined) return
  if (process.platform === 'win32') {
    const killer = childProcess.spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
      windowsHide: true,
      stdio: 'ignore',
    })
    killer.on('error', () => {})
    killer.unref()
    return
  }
  try {
    // The child leads its own process group (detached), so this takes the tree.
    process.kill(-child.pid, 'SIGKILL')
  } catch (error) {
    if (error.code !== 'ESRCH' && child.exitCode === null) child.kill('SIGKILL')
  }
}

class Cancelled extends Error {}

/**
 * Runs `python <argv>` in the project without a shell. Resolves stdout on exit
 * 0; rejects with a typed failure, or with Cancelled after `signal` aborts
 * (`$/cancelRequest`), which kills only this request's process tree.
 */
function runTaskStatus(root, argv, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Cancelled('cancelled'))
      return
    }
    const child = childProcess.spawn('python', argv, {
      cwd: root,
      shell: false,
      windowsHide: true,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONDONTWRITEBYTECODE: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    })
    const stdout = []
    const stderr = []
    let stdoutBytes = 0
    let failure = null
    let settled = false
    const stop = (error) => {
      if (failure === null) failure = error
      killTree(child)
    }
    const onAbort = () => stop(new Cancelled('cancelled'))
    const timer = setTimeout(
      () =>
        stop(
          new AdapterFailure(
            'runtime',
            `Cannot run python ${SCRIPT} --json: timed out after ${TASK_STATUS_TIMEOUT_MS / 1000} s`,
          ),
        ),
      TASK_STATUS_TIMEOUT_MS,
    )
    signal.addEventListener('abort', onAbort, { once: true })
    const finish = (error, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      if (error) reject(error)
      else resolve(value)
    }
    child.stdout.on('data', (chunk) => {
      stdoutBytes += chunk.length
      if (stdoutBytes > STDOUT_LIMIT_BYTES) {
        stop(
          new AdapterFailure(
            'runtime',
            `Cannot run python ${SCRIPT} --json: stdout exceeded ${STDOUT_LIMIT_BYTES} bytes`,
          ),
        )
        return
      }
      stdout.push(chunk)
    })
    child.stderr.on('data', (chunk) => stderr.push(chunk))
    child.on('error', (error) =>
      finish(
        failure ??
          new AdapterFailure(
            'runtime',
            `Cannot run python ${SCRIPT} --json: ${error.message}. Install Python 3.11 or newer from python.org and ensure the python command is on PATH`,
          ),
      ),
    )
    child.on('close', (status) => {
      const stderrText = Buffer.concat(stderr).toString('utf8')
      if (stderrText.length > 0) process.stderr.write(stderrText)
      if (failure !== null) return finish(failure)
      if (status !== 0) {
        if (stderrText.includes('task record not found; canonical record:')) {
          return finish(
            new AdapterFailure(
              'transient',
              'A task record moved between live and archive while reading; retry snapshot',
            ),
          )
        }
        return finish(
          new AdapterFailure(
            'runtime',
            `python ${SCRIPT} --json failed with exit code ${status}; check Python and the project's Agent Harness installation`,
          ),
        )
      }
      finish(null, Buffer.concat(stdout))
    })
  })
}

/**
 * `action` is `test` or `snapshot`; `params` is `{ config, project }` (spec
 * Behaviour 4). `signal` aborts the running task-status process.
 */
async function handle(action, params, signal = new AbortController().signal) {
  if (!object(params) || !object(params.project) || !nonblank(params.project.root))
    throw new AdapterFailure('config', 'Request has no project.root')
  if (params.project.environment !== 'local')
    throw new AdapterFailure('config', 'Only local projects are supported')
  if (!['test', 'snapshot'].includes(action)) throw new AdapterFailure('internal', 'Unknown action')
  const root = params.project.root
  try {
    if (!fs.statSync(root).isDirectory()) throw new Error('not a directory')
  } catch (error) {
    throw new AdapterFailure('config', `Cannot read project directory: ${error.message}`)
  }
  containedFile(root, SCRIPT, 'runtime')
  const recordPaths = discoverTaskRecordPaths(root)
  if (recordPaths.length === 0) {
    if (action === 'test') return { summary: '0 task records, 0 completed' }
    return {
      schemaVersion: 1,
      generatedAt: new Date().toISOString(),
      tasks: [],
      watch: [{ path: TASKS_ROOT, recursive: true }],
    }
  }
  const argv = [SCRIPT, '--json', ...recordPaths]
  const commandLineLength = ['python', ...argv].reduce((sum, arg) => sum + arg.length + 3, 0)
  if (commandLineLength > MAX_COMMAND_LINE_CHARS) {
    throw new AdapterFailure(
      'runtime',
      `Discovered ${recordPaths.length} task records (${commandLineLength} command-line chars), exceeding the OS command-line limit (${MAX_COMMAND_LINE_CHARS} chars) for python ${SCRIPT} --json`,
    )
  }
  const output = await runTaskStatus(root, argv, signal)
  let source
  try {
    source = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(output))
  } catch {
    malformed('command did not return exactly one UTF-8 JSON object')
  }
  const snapshot = mapSnapshot(source, root)
  if (action === 'test')
    return {
      summary: `${snapshot.tasks.length} task records, ${snapshot.tasks.filter((task) => task.state === 'completed').length} completed`,
    }
  return snapshot
}

module.exports = { AdapterFailure, Cancelled, handle, mapSnapshot }
