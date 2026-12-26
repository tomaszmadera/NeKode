import { fork } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import type { TerminalCommandState } from '@shared/ipc-contract'

// Whether a shell runs a command now (bottom-auxiliary-terminal spec
// Behaviour 19). A check that cannot tell answers `unknown` or rejects; it
// never answers `idle`, because `idle` lets the action start a second copy.

const CONSOLE_LIST_TIMEOUT_MS = 5_000

/**
 * `/proc/<pid>/stat` of the shell: a command runs in the foreground when the
 * terminal's foreground process group is not the shell's own group. The
 * second field is the program name in parentheses and can hold any character.
 */
export function commandStateFromStat(stat: string): TerminalCommandState {
  const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
  const group = Number(fields[2])
  const foreground = Number(fields[5])
  if (!(group > 0) || !(foreground > 0)) return 'unknown'
  return foreground === group ? 'idle' : 'running'
}

/** Processes attached to the shell's console, without the helper that read them. */
export function commandStateFromConsole(
  shellPid: number,
  helperPid: number | undefined,
  attached: readonly number[],
): TerminalCommandState {
  if (!attached.includes(shellPid)) return 'unknown'
  return attached.some((pid) => pid !== shellPid && pid !== helperPid) ? 'running' : 'idle'
}

/**
 * node-pty ships the helper that attaches to another console. Its own caller
 * answers a timeout with the shell alone, which would read as `idle`, so the
 * helper is started here and a failure rejects.
 */
function readConsole(shellPid: number): Promise<TerminalCommandState> {
  return new Promise((resolve, reject) => {
    const library = dirname(createRequire(__filename).resolve('node-pty'))
    const helper = fork(join(library, 'conpty_console_list_agent'), [String(shellPid)], {
      silent: true,
    })
    const timer = setTimeout(() => {
      helper.kill()
      reject(new Error('The console process list timed out.'))
    }, CONSOLE_LIST_TIMEOUT_MS)
    helper.once('message', (message) => {
      clearTimeout(timer)
      const attached = (message as { consoleProcessList?: unknown }).consoleProcessList
      resolve(
        Array.isArray(attached)
          ? commandStateFromConsole(shellPid, helper.pid, attached as number[])
          : 'unknown',
      )
    })
    helper.once('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    helper.once('exit', (code) => {
      clearTimeout(timer)
      reject(new Error(`The console process list helper exited with code ${code}.`))
    })
  })
}

export async function readCommandState(shellPid: number): Promise<TerminalCommandState> {
  if (process.platform === 'win32') return readConsole(shellPid)
  if (process.platform === 'linux') {
    return commandStateFromStat(await readFile(`/proc/${shellPid}/stat`, 'utf8'))
  }
  return 'unknown'
}
