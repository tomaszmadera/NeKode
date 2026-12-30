import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { rmSync, writeFileSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type {
  ResumeCommandSource,
  ResumeSourceCandidate,
} from '@shared/contracts/resume-sources-contract'
import { AppError } from '@shared/ipc-error'
import { z } from 'zod'
import { killTree } from '../process-tree'
import {
  abortableResumeInspection,
  checkResumeCancelled,
  inspectResumeFile,
  resumeCommandInvocation,
  resumePathContext,
} from './resume-source-files'
import {
  resolveWindowsExecutable,
  SUPERVISOR_CONTAINMENT_FAILED,
  SUPERVISOR_START_FAILED,
  SUPERVISOR_STOPPED,
  WSL_RESUME_SUPERVISOR,
  windowsResumeInvocation,
} from './resume-source-supervisor'

export const MAX_RESUME_STDOUT_BYTES = 10 * 1024 * 1024
const nonblank = z
  .string()
  .max(32768)
  .refine((text) => text.trim().length > 0 && !text.includes('\u0000'))
const taskSchema = z.object({
  id: nonblank,
  title: nonblank,
  path: nonblank,
  status: nonblank.optional(),
  current_phase: nonblank.optional(),
  current_step: nonblank.optional(),
  next_action: nonblank.optional(),
  awaiting_resumption: z.boolean().optional(),
})
const envelopeSchema = z.object({ success: z.literal(true), tasks: z.array(taskSchema) })
const harnessEnvelope = envelopeSchema.extend({
  complete: z.literal(true).optional(),
  tasks: z.array(
    taskSchema.extend({
      owner_root: nonblank.optional(),
      canonical_path: nonblank.optional(),
      branch: nonblank.nullish(),
    }),
  ),
})
/** The producer's own failed payload: taskctl list --json exits 2 with this on stdout. */
const failureSchema = z.object({
  success: z.literal(false),
  error: z.string().optional(),
  diagnostics: z
    .array(z.object({ code: z.string().optional(), error: z.string().optional() }))
    .optional(),
})
/** Upper bound on the producer's own failure detail quoted in one message. */
const MAX_FAILURE_DETAIL_CHARS = 400
const clamp = (text: string, limit: number) => {
  // Collapse whitespace and drop control characters so producer text stays one line.
  const line = text
    .replace(/\p{Cc}/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return line.length > limit ? `${line.slice(0, limit)}...` : line
}
/** The producer's diagnostics explain a non-zero exit better than any fixed hint. */
const failureDetail = (output: string): string | null => {
  let parsed: unknown
  try {
    parsed = JSON.parse(output)
  } catch {
    return null
  }
  const failure = failureSchema.safeParse(parsed)
  if (!failure.success) return null
  const detail = [
    ...(failure.data.diagnostics ?? []).map(({ code, error }) =>
      [code, error === undefined ? '' : `(${clamp(error, 200)})`].filter(Boolean).join(' '),
    ),
    ...(failure.data.error === undefined ? [] : [`error: ${failure.data.error}`]),
  ]
    .filter((part) => part !== '')
    .join('; ')
  return detail === '' ? null : clamp(detail, MAX_FAILURE_DETAIL_CHARS)
}
const run = promisify(execFile)
/** Total budget for one Windows stop request; the supervisor gets the grace, the wait for close the rest. */
const STOP_BUDGET_MS = 3000
/** How long the supervisor gets to stop its job before the tree-kill fallback runs. */
const STOP_GRACE_MS = 1200
const delay = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms).unref()
  })

const startFailure = (source: ResumeCommandSource, harness: boolean) =>
  new AppError(
    'config',
    harness
      ? 'Agent Harness discovery cannot start Python. Install Python in the project runtime and retry.'
      : `Cannot start Resume discovery executable ${source.executable}. Install it in the project runtime or edit the template.`,
  )
const stopFailure = () =>
  new AppError(
    'config',
    'Cannot stop owned Resume discovery processes. Close the source processes and retry.',
  )

/** Fixed utility argv only; no source text is interpreted by a shell. */
export async function killWslSource(
  distribution: string,
  marker: string,
  runner: (
    file: string,
    args: string[],
    options: { timeout: number; windowsHide: boolean; signal: AbortSignal },
  ) => Promise<{ stdout: string }> = run,
): Promise<void> {
  const signal = AbortSignal.timeout(3000)
  const utility = async (...args: string[]) => {
    try {
      return (
        await runner('wsl.exe', ['--distribution', distribution, '--exec', ...args], {
          timeout: 3000,
          windowsHide: true,
          signal,
        })
      ).stdout.trim()
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 1)
        return ''
      throw new AppError(
        'config',
        'Cannot stop WSL Resume discovery. Install the WSL setsid, pgrep, ps and kill utilities.',
      )
    }
  }
  // Read all group identities before stopping any wrapper. Shell and setsid parents
  // can appear in either order; killing one must not erase the other's group identity.
  const parents = await utility('pgrep', '-f', `NEKODE_RESUME_REQUEST=${marker}`)
  const pids = parents.split(/\s+/).filter((value) => /^\d+$/.test(value))
  const groups = new Set<string>()
  for (const pid of pids) {
    const group = await utility('ps', '-o', 'pgid=', '-p', pid)
    if (group === pid) groups.add(group)
  }
  for (const group of groups) await utility('kill', '-KILL', '--', `-${group}`)
  for (const pid of pids) {
    await utility('kill', '-KILL', '--', pid)
  }
}

export async function runResumeCommand(
  projectPath: string,
  source: ResumeCommandSource,
  signal: AbortSignal,
  deps: {
    spawnProcess?: typeof spawn
    maxBytes?: number
    /** Tests inject the WSL stop so it can be observed without invoking wsl.exe. */
    stopWslSource?: typeof killWslSource
  } = {},
): Promise<unknown> {
  checkResumeCancelled(signal)
  const harness = source.protocol === 'agent-harness'
  const context = resumePathContext(projectPath)
  const runtimeInvocation = resumeCommandInvocation(
    projectPath,
    source.executable,
    source.args,
    harness,
  )
  let windows: ReturnType<typeof windowsResumeInvocation> | null = null
  // The Windows supervisor owns the job object, so it stops the tree itself.
  let stopPath: string | null = null
  // One deadline keeps the supervisor wait and the wait for `close` inside STOP_BUDGET_MS.
  let stopDeadline: number | null = null
  if (context.wsl === null && process.platform === 'win32') {
    const application = resolveWindowsExecutable(source.executable, projectPath, process.env.PATH)
    if (application === null) throw startFailure(source, harness)
    stopPath = join(tmpdir(), `nekode-resume-stop-${process.pid}-${randomUUID()}`)
    windows = windowsResumeInvocation(source, process.env.SystemRoot, application, stopPath)
  }
  const invocation = windows === null ? runtimeInvocation : { ...windows, cwd: projectPath }
  const marker = randomUUID()
  if (context.wsl !== null) {
    // A separate Linux session permits cancelling the full source process group.
    const execAt = invocation.args.indexOf('--exec') + 1
    invocation.args.splice(
      execAt,
      0,
      'setsid',
      '--fork',
      '--wait',
      'sh',
      '-c',
      WSL_RESUME_SUPERVISOR,
      `NEKODE_RESUME_REQUEST=${marker}`,
    )
  }
  const spawner = deps.spawnProcess ?? spawn
  const child = spawner(invocation.file, invocation.args, {
    cwd: invocation.cwd,
    windowsHide: true,
    shell: false,
    stdio: [windows === null ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    env: {
      ...process.env,
      ...(harness ? { TASKCTL_ROOT: context.wsl?.linuxPath ?? projectPath } : {}),
    },
    ...(process.platform === 'win32' ? {} : { detached: true }),
  })
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let output = ''
  let bytes = 0
  let failure: AppError | null = null
  let cleanup: Promise<void> | null = null
  let stopped!: () => void
  const stopping = new Promise<void>((resolve) => {
    stopped = resolve
  })
  const killNative = () => {
    if (process.platform !== 'win32' && child.pid !== undefined) {
      try {
        process.kill(-child.pid, 'SIGKILL')
        return
      } catch (error) {
        // ESRCH: the group is already empty. Any other failure leaves owned processes alive.
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw stopFailure()
      }
    }
    killTree(child, spawner)
  }
  const requestStop = () => {
    if (stopPath === null) return
    try {
      writeFileSync(stopPath, '')
    } catch {
      // The tree kill below remains the fallback when the request cannot be written.
    }
  }
  const cleanupStopFile = () => {
    if (stopPath === null) return
    try {
      rmSync(stopPath, { force: true })
    } catch {
      // A stale marker in the temp directory is harmless.
    }
  }
  const terminate = () => {
    if (cleanup !== null) return
    requestStop()
    if (stopPath !== null) stopDeadline = Date.now() + STOP_BUDGET_MS
    const pending = (
      context.wsl === null
        ? Promise.resolve()
        : (deps.stopWslSource ?? killWslSource)(context.wsl.distribution, marker)
    )
      .then(async () => {
        // Give the supervisor a moment to stop its own job before falling back.
        if (stopPath !== null) await Promise.race([closed, delay(STOP_GRACE_MS)])
      })
      .finally(killNative)
    cleanup = pending
    void pending.then(stopped, stopped)
    // The promise is awaited below; attach a handler now to avoid an unhandled rejection.
    void pending.catch(() => undefined)
  }
  const abort = () => {
    terminate()
  }
  signal.addEventListener('abort', abort, { once: true })
  child.stdout?.on('data', (chunk: Buffer) => {
    if (failure !== null || signal.aborted) return
    bytes += chunk.length
    if (bytes > (deps.maxBytes ?? MAX_RESUME_STDOUT_BYTES)) {
      failure = new AppError('config', 'Resume discovery stdout exceeds the 10 MiB limit.')
      terminate()
      return
    }
    try {
      output += decoder.decode(chunk, { stream: true })
    } catch {
      failure = new AppError('config', 'Resume discovery must output valid UTF-8 JSON.')
      terminate()
    }
  })
  // Drain stderr without retaining potentially sensitive source data.
  child.stderr?.resume()
  const closed = new Promise<{ code: number | null; error?: Error }>((resolve) => {
    child.once('close', (code) => resolve({ code }))
    child.once('error', (error) => resolve({ code: null, error }))
    if (signal.aborted) abort()
  })
  child.once('exit', () => {
    if (process.platform !== 'win32') terminate()
  })
  // A failed spawn can close stdin early; the process error below owns that diagnostic.
  child.stdin?.on('error', () => undefined)
  if (windows !== null) child.stdin?.end(windows.stdin)
  let result: { code: number | null; error?: Error }
  try {
    result = await Promise.race([
      closed,
      stopping.then(async () => {
        await cleanup
        let timer: ReturnType<typeof setTimeout> | undefined
        // The supervisor wait already spent part of the budget; only the remainder is left for `close`.
        const budget =
          stopDeadline === null ? STOP_BUDGET_MS : Math.max(0, stopDeadline - Date.now())
        try {
          return await Promise.race([
            closed,
            new Promise<never>((_resolve, reject) => {
              timer = setTimeout(() => reject(stopFailure()), budget)
            }),
          ])
        } finally {
          clearTimeout(timer)
        }
      }),
    ])
  } finally {
    signal.removeEventListener('abort', abort)
    cleanupStopFile()
  }
  if (cleanup !== null) await cleanup
  checkResumeCancelled(signal)
  if (failure !== null) throw failure
  // Reserved codes are meaningful only when a fixed supervisor owns the source process.
  const supervised = windows !== null || context.wsl !== null
  // The supervisor stopped its job because this request asked for it; that is a cancel, never a stop failure.
  // Only the Windows supervisor reserves 251; the WSL supervisor propagates the source's own exit status.
  if (windows !== null && result.code === SUPERVISOR_STOPPED)
    throw new AppError('conflict', 'Resume discovery was cancelled.')
  if (supervised && result.code === SUPERVISOR_CONTAINMENT_FAILED)
    throw new AppError(
      'config',
      'Resume source process containment failed. Check Windows PowerShell or the WSL supervisor utilities and retry.',
    )
  if (result.error !== undefined || (windows !== null && result.code === SUPERVISOR_START_FAILED))
    throw startFailure(source, harness)
  if (result.code !== 0) {
    let tail = ''
    try {
      tail = decoder.decode()
    } catch {
      // A truncated final code point cannot complete a JSON payload.
    }
    const detail = harness ? failureDetail(output + tail) : null
    if (detail !== null)
      throw new AppError(
        'config',
        `Agent Harness discovery failed (exit ${result.code}). ${detail}`,
      )
    throw new AppError(
      'config',
      harness
        ? 'Agent Harness discovery failed. Check .agents/scripts/taskctl exists and update Agent Harness to a version supporting taskctl list --json.'
        : context.wsl !== null
          ? 'WSL Resume discovery failed. Install setsid (util-linux), pgrep and ps (procps), sh and kill in the distribution, and check the saved executable and arguments.'
          : 'Resume discovery command failed. Run the saved executable and arguments in the project runtime to diagnose it.',
    )
  }
  try {
    return JSON.parse(output + decoder.decode())
  } catch {
    throw new AppError('config', 'Resume discovery must output one valid UTF-8 JSON object.')
  }
}

async function registeredOwners(root: string, signal: AbortSignal) {
  const context = resumePathContext(root)
  const invocation = resumeCommandInvocation(
    root,
    'git',
    ['worktree', 'list', '--porcelain', '-z'],
    false,
  )
  try {
    const { stdout } = await run(invocation.file, invocation.args, {
      cwd: invocation.cwd,
      signal,
      windowsHide: true,
      encoding: 'utf8',
    })
    const owners = new Set<string>()
    for (const block of stdout.split('\0\0')) {
      const [line, ...fields] = block.split('\0')
      if (
        !line.startsWith('worktree ') ||
        fields.includes('bare') ||
        fields.some((field) => field.startsWith('prunable'))
      )
        continue
      owners.add(context.pathIdentity(context.filesystem(line.slice(9))))
    }
    return owners
  } catch {
    checkResumeCancelled(signal)
    throw new AppError(
      'config',
      'Cannot verify registered Git worktrees. Check Git and refresh Resume.',
    )
  }
}

export async function discoverResumeCommand(
  projectPath: string,
  source: ResumeCommandSource,
  signal: AbortSignal,
  runner: typeof runResumeCommand = runResumeCommand,
): Promise<ResumeSourceCandidate[]> {
  const context = resumePathContext(projectPath)
  if (source.protocol === 'agent-harness') {
    // Distinguish a missing producer from an unsupported command or malformed output.
    try {
      await abortableResumeInspection(
        () => realpath(context.filesystem('.agents/scripts/taskctl')),
        signal,
      )
    } catch {
      checkResumeCancelled(signal)
      throw new AppError(
        'config',
        'Agent Harness script .agents/scripts/taskctl is missing. Install Agent Harness in this project.',
      )
    }
  }
  const payload = await runner(projectPath, source, signal)
  const response =
    source.protocol === 'agent-harness'
      ? harnessEnvelope.safeParse(payload)
      : envelopeSchema.safeParse(payload)
  if (!response.success)
    throw new AppError(
      'config',
      source.protocol === 'agent-harness'
        ? 'Incompatible Agent Harness output. Update Agent Harness to a version supporting taskctl list --json.'
        : 'Invalid Resume discovery output. Expected success: true and tasks with id, title and path; optional metadata must have valid types.',
    )
  return abortableResumeInspection(async () => {
    const ids = new Set<string>()
    const paths = new Set<string>()
    const candidates: ResumeSourceCandidate[] = []
    const root = await realpath(projectPath)
    const canonicalContext = resumePathContext(root)
    const checkRuntime = (path: string) => {
      const distribution = resumePathContext(path).wsl?.distribution.toLowerCase()
      if (distribution !== context.wsl?.distribution.toLowerCase())
        throw new AppError('config', 'Resume worktree crosses the project runtime boundary.')
    }
    checkRuntime(root)
    let registrations: Set<string> | undefined
    const rows: z.output<typeof harnessEnvelope>['tasks'] = response.data.tasks
    for (const row of rows) {
      const { owner_root, canonical_path, branch, ...task } = row
      checkResumeCancelled(signal)
      if (
        source.protocol === 'agent-harness' &&
        (!['active', 'blocked'].includes(task.status ?? '') ||
          task.current_phase === undefined ||
          task.current_step === undefined ||
          task.next_action === undefined ||
          task.awaiting_resumption === undefined)
      )
        throw new AppError(
          'config',
          'Incompatible Agent Harness task metadata. Update Agent Harness; only unfinished active or blocked tasks are accepted.',
        )
      if (owner_root && !context.absolute(owner_root))
        throw new AppError('config', 'Expected an absolute worktree owner.')
      const owner = owner_root ? context.filesystem(owner_root) : projectPath
      checkRuntime(owner)
      const ownerKey = context.pathIdentity(owner)
      const linked =
        ownerKey !== context.pathIdentity(projectPath) &&
        ownerKey !== canonicalContext.pathIdentity(root)
      if (linked) {
        registrations ??= await registeredOwners(root, signal)
        if (!registrations.has(ownerKey))
          throw new AppError(
            'config',
            'Resume owner is not a registered Git worktree. Refresh the list.',
          )
      }
      const ownerContext = resumePathContext(owner)
      const path = ownerContext.filesystem(task.path)
      if (!ownerContext.contains(owner, path))
        throw new AppError('config', 'Resume discovery reported a path outside the project.')
      try {
        const ownerPath = linked ? await realpath(owner) : root
        checkRuntime(ownerPath)
        if (linked && context.pathIdentity(ownerPath) !== ownerKey)
          throw new AppError('config', 'Registered worktree changed. Refresh Resume.')
        const canonical = await realpath(path)
        checkRuntime(canonical)
        if (!canonicalContext.contains(ownerPath, canonical))
          throw new AppError('config', 'Resume discovery reported a path outside the project.')
        const identity = JSON.stringify([
          canonicalContext.pathIdentity(ownerPath),
          task.id.toLowerCase(),
        ])
        const pathIdentity = canonicalContext.pathIdentity(canonical)
        if (
          canonical_path &&
          (!context.absolute(canonical_path) ||
            context.pathIdentity(context.filesystem(canonical_path)) !== pathIdentity)
        )
          throw new AppError('config', 'Resume canonical path disagrees with the worktree record.')
        if (ids.has(identity) || paths.has(pathIdentity))
          throw new AppError(
            'config',
            'Resume discovery reported duplicate or conflicting identities or paths.',
          )
        ids.add(identity)
        paths.add(pathIdentity)
        const modifiedAt = await inspectResumeFile(canonical, signal)
        candidates.push({
          ...task,
          path: canonical,
          ...(owner_root && {
            ownerPath,
            worktree: {
              directory: ownerContext.wsl?.linuxPath ?? ownerPath,
              branch: branch ?? undefined,
              linked,
            },
          }),
          displayPath: linked
            ? (resumePathContext(canonical).wsl?.linuxPath ?? canonical)
            : canonicalContext.display(canonical),
          modifiedAt,
        })
      } catch (error) {
        checkResumeCancelled(signal)
        if (error instanceof AppError) throw error
        throw new AppError(
          'config',
          'Resume discovery reported an unreadable or missing file. Fix the source and retry.',
        )
      }
    }
    candidates.sort((a, b) => a.id.localeCompare(b.id) || a.path.localeCompare(b.path))
    return candidates
  }, signal)
}
