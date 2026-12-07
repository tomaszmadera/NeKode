import { type ChildProcess, spawn } from 'node:child_process'

export type KillProcessFn = (pid: number, signal: NodeJS.Signals) => void

/**
 * Kills a child process and its descendants.
 *
 * - Windows: `child.kill()` hits only the direct child, so `taskkill /PID <pid> /T /F`
 *   takes the tree while the leader PID is still live (`child.exitCode === null`).
 * - POSIX: the child is spawned detached as its own process-group leader, so
 *   `kill(-pid, 'SIGKILL')` takes the whole group even after the leader exited
 *   (grandchildren can keep the group alive). `ESRCH` means the group is already
 *   gone; otherwise a still-live leader falls back to `child.kill('SIGKILL')`.
 */
export function killTree(
  child: ChildProcess,
  spawner: typeof spawn = spawn,
  platform: NodeJS.Platform = process.platform,
  kill: KillProcessFn = (pid, signal) => process.kill(pid, signal),
): void {
  if (child.pid === undefined) {
    return
  }
  if (platform === 'win32') {
    if (child.exitCode != null || child.signalCode != null) {
      return
    }
    try {
      const killer = spawner('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        windowsHide: true,
      })
      killer.on('error', () => {})
      killer.unref?.()
    } catch {
      // Ignore synchronous spawn failure during process tree cleanup.
    }
    return
  }
  try {
    kill(-child.pid, 'SIGKILL')
    return
  } catch (error) {
    // ESRCH: the whole process group is already gone.
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') {
      return
    }
  }
  if (child.exitCode === null && child.signalCode === null) {
    try {
      child.kill('SIGKILL')
    } catch {
      // Ignore synchronous kill failure during process tree cleanup.
    }
  }
}
