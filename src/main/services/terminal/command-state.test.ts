import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { commandStateFromConsole, commandStateFromStat, readCommandState } from './command-state'
import { createNodePty } from './node-pty-factory'
import type { PtyProcessLike } from './terminal-service'

describe('command state of a bottom terminal (bottom-auxiliary-terminal Behaviour 19)', () => {
  // Field order of /proc/<pid>/stat: pid (comm) state ppid pgrp session tty_nr tpgid ...
  it.each([
    ['the shell waits at its prompt', '100 (bash) S 1 100 100 34816 100 4194304', 'idle'],
    ['another group is in the foreground', '100 (bash) S 1 100 100 34816 205 4194304', 'running'],
    ['the program name has spaces and brackets', '100 (a) b) S 1 100 100 34816 205 0', 'running'],
    ['the process has no terminal', '100 (bash) S 1 100 100 0 -1 4194304', 'unknown'],
    ['the line is not a process status', '', 'unknown'],
  ])('%s', (_name, stat, expected) => {
    expect(commandStateFromStat(stat)).toBe(expected)
  })

  it.each([
    ['the shell alone', [100, 7], 'idle'],
    ['a child of the shell', [100, 7, 205], 'running'],
    ['a list without the shell', [7], 'unknown'],
  ])('reads a Windows console with %s', (_name, attached, expected) => {
    expect(commandStateFromConsole(100, 7, attached)).toBe(expected)
  })
})

describe('command state of a real shell', () => {
  let pty: PtyProcessLike | undefined
  afterEach(() => {
    pty?.kill()
    pty = undefined
  })

  it.runIf(process.platform === 'linux' || process.platform === 'win32')(
    'is idle at the prompt, running during a command and idle again after it',
    { timeout: 60_000 },
    async () => {
      const windows = process.platform === 'win32'
      const shell = createNodePty({
        file: windows ? 'powershell.exe' : '/bin/bash',
        args: windows ? ['-NoLogo', '-NoProfile'] : ['--norc', '--noprofile', '-i'],
        cwd: tmpdir(),
        cols: 80,
        rows: 24,
        env: { ...process.env } as Record<string, string>,
      })
      pty = shell
      let output = ''
      shell.onData((data) => {
        output += data
      })
      const reaches = (state: string): Promise<void> =>
        vi.waitFor(async () => expect(await readCommandState(shell.pid)).toBe(state), {
          timeout: 20_000,
          interval: 100,
        })
      await vi.waitFor(() => expect(output).not.toBe(''), { timeout: 20_000 })
      await reaches('idle')
      shell.write(windows ? 'ping -n 4 127.0.0.1\r' : 'sleep 2\r')
      await reaches('running')
      await reaches('idle')
    },
  )
})
