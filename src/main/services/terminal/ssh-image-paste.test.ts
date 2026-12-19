import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseSshTarget, type SshTarget } from '@shared/ssh-target'
import { PASTE_IMAGE_MAX_BYTES } from '@shared/terminal-image-paste'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { realRunner, SshClient } from '../ssh/ssh-client'
import {
  PASTE_IMAGE_NAME_PATTERN,
  PASTE_IMAGE_SCRIPT,
  pasteImageName,
  type SshInputScriptClient,
  uploadPasteImage,
} from './ssh-image-paste'

// Image paste upload (spec ssh-terminal-image-paste Invariants 4-8 and
// Failure behavior). Expected values come from the spec: the remote location
// `$HOME/.cache/nekode/paste/<name>`, mode 600, the 24-hour cleanup, the
// 20 MiB limit and the typed messages.

const HARNESS = fileURLToPath(new URL('../../test-support/fake-ssh.cjs', import.meta.url))
const NAME = 'clip-20261219-040506-deadbeef.png'

function target(value: string): SshTarget {
  const parsed = parseSshTarget(value)
  if (parsed === null) throw new Error(`bad fixture: ${value}`)
  return parsed
}

function fakeClient(result: { exitCode: number; fields: string[] }) {
  const runScriptWithInput = vi.fn<SshInputScriptClient['runScriptWithInput']>(async () => result)
  return { client: { runScriptWithInput }, runScriptWithInput }
}

describe('pasteImageName', () => {
  it('uses the UTC time and an 8-hex suffix', () => {
    const name = pasteImageName(new Date(Date.UTC(2026, 11, 19, 4, 5, 6)), () => 'deadbeef')
    expect(name).toBe(NAME)
    expect(pasteImageName()).toMatch(PASTE_IMAGE_NAME_PATTERN)
  })
})

describe('uploadPasteImage', () => {
  const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])

  it('sends the bytes on stdin with the name as positional data and returns the path', async () => {
    const { client, runScriptWithInput } = fakeClient({
      exitCode: 0,
      fields: [`/home/tomek/.cache/nekode/paste/${NAME}`, ''],
    })
    const host = target('ssh://tomek@minipc/srv/app')
    await expect(uploadPasteImage(client, host, png, NAME)).resolves.toBe(
      `/home/tomek/.cache/nekode/paste/${NAME}`,
    )
    expect(runScriptWithInput).toHaveBeenCalledExactlyOnceWith(
      host,
      PASTE_IMAGE_SCRIPT,
      [NAME],
      png,
    )
    expect(PASTE_IMAGE_SCRIPT).not.toContain(NAME)
  })

  it('rejects an image over 20 MiB before any ssh invocation', async () => {
    const { client, runScriptWithInput } = fakeClient({ exitCode: 0, fields: [] })
    await expect(
      uploadPasteImage(
        client,
        target('ssh://host/p'),
        new Uint8Array(PASTE_IMAGE_MAX_BYTES + 1),
        NAME,
      ),
    ).rejects.toMatchObject({
      code: 'validation',
      message: 'The image is too large to paste (limit 20 MiB).',
    })
    expect(runScriptWithInput).not.toHaveBeenCalled()
  })

  it.each([
    ['a failed remote write', { exitCode: 1, fields: [''] }],
    ['a relative path', { exitCode: 0, fields: [`.cache/nekode/paste/${NAME}`, ''] }],
    ['another file name', { exitCode: 0, fields: ['/home/u/.cache/nekode/paste/other.png', ''] }],
  ])('maps %s to the save error', async (_label, result) => {
    const { client } = fakeClient(result)
    await expect(uploadPasteImage(client, target('ssh://host/p'), png, NAME)).rejects.toMatchObject(
      {
        code: 'unknown',
        message: 'The image could not be saved on the SSH host.',
      },
    )
  })
})

function posixShellAvailable(): boolean {
  const result = spawnSync('sh', ['-c', 'true'])
  return result.error === undefined && result.status === 0
}

// The real remote script under a real POSIX `sh`, reached through the fake ssh
// harness and the default execFile runner, so the stdin pipe is the shipped
// one. Windows hosts skip it: Git sh maps HOME and temp paths differently, and
// the remote side of this contract is always POSIX.
describe.skipIf(process.platform === 'win32' || !posixShellAvailable())(
  'paste script through the fake ssh harness',
  { timeout: 15_000 },
  () => {
    const dirs: string[] = []
    afterEach(() => {
      vi.unstubAllEnvs()
      while (dirs.length > 0) rmSync(dirs.pop() as string, { recursive: true, force: true })
    })

    function harnessClient(): SshClient {
      return new SshClient({
        platform: 'linux',
        run: (_file, args, input) => realRunner(process.execPath, [HARNESS, ...args], input),
      })
    }

    it('writes the stdin bytes with mode 600, prints the path and removes files older than 24 hours', async () => {
      const home = mkdtempSync(join(tmpdir(), 'nekode-paste-home-'))
      dirs.push(home)
      vi.stubEnv('HOME', home)
      const pasteDir = join(home, '.cache', 'nekode', 'paste')
      mkdirSync(pasteDir, { recursive: true })
      const stale = join(pasteDir, 'clip-20261201-000000-00000000.png')
      // 30 hours old: `-mtime +0` removes it, `-mtime +1` would keep it.
      const dayOld = join(pasteDir, 'clip-20261218-000000-22222222.png')
      const recent = join(pasteDir, 'clip-20261219-000000-11111111.png')
      const unrelated = join(pasteDir, 'notes.txt')
      for (const file of [stale, dayOld, recent, unrelated]) writeFileSync(file, 'x')
      const now = Date.now() / 1000
      utimesSync(stale, now - 2 * 24 * 3600, now - 2 * 24 * 3600)
      utimesSync(dayOld, now - 30 * 3600, now - 30 * 3600)
      utimesSync(unrelated, now - 2 * 24 * 3600, now - 2 * 24 * 3600)
      utimesSync(recent, now - 3600, now - 3600)

      // Every byte value, so a text-mode pipe or a lost NUL fails the check.
      const png = new Uint8Array(4096).map((_, index) => index % 256)
      const path = await uploadPasteImage(harnessClient(), target('ssh://host/srv/app'), png, NAME)

      expect(path).toBe(join(pasteDir, NAME))
      expect(new Uint8Array(readFileSync(path))).toEqual(png)
      expect(statSync(path).mode & 0o777).toBe(0o600)
      expect(existsSync(stale)).toBe(false)
      expect(existsSync(dayOld)).toBe(false)
      expect(existsSync(recent)).toBe(true)
      expect(existsSync(unrelated)).toBe(true)
    })

    it('reports the save error and leaves no file when the directory cannot be created', async () => {
      const home = mkdtempSync(join(tmpdir(), 'nekode-paste-home-'))
      dirs.push(home)
      vi.stubEnv('HOME', home)
      // `.cache` is a file, so `mkdir -p` fails.
      writeFileSync(join(home, '.cache'), 'not a directory')
      await expect(
        uploadPasteImage(harnessClient(), target('ssh://host/srv/app'), new Uint8Array([1]), NAME),
      ).rejects.toMatchObject({
        code: 'unknown',
        message: 'The image could not be saved on the SSH host.',
      })
      // Nothing was written: `.cache` is still the plain file it was.
      expect(readdirSync(home)).toEqual(['.cache'])
      expect(readFileSync(join(home, '.cache'), 'utf8')).toBe('not a directory')
    })
  },
)
