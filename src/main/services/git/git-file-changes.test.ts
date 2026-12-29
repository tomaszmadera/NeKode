import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseSshTarget } from '@shared/ssh-target'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  type GitRemoteRequest,
  GitService,
  type GitStatusRunner,
  type GitStatusRunResult,
  parseGitFileDiff,
  parseGitFileState,
} from './git-service'

// Changes of one file since the last commit (spec project-files-view Behaviour
// 26 and Data/API): the diff parser on fixtures, the service over local and SSH
// runners, and one run of the real `git` on a temporary repository.

const HEADER = [
  'diff --git a/src/app.ts b/src/app.ts',
  'index 1111111..2222222 100644',
  '--- a/src/app.ts',
  '+++ b/src/app.ts',
]

function diff(...lines: string[]): string {
  return `${[...HEADER, ...lines].join('\n')}\n`
}

describe('parseGitFileDiff', () => {
  it('reads modified, added and removed places with their new-file line', () => {
    expect(
      parseGitFileDiff(
        diff(
          '@@ -2 +2 @@ function a() {',
          '-old',
          '+new',
          '@@ -5,0 +6,2 @@',
          '+one',
          '+two',
          '@@ -9,2 +11,0 @@',
          '-gone',
          '-too',
        ),
      ),
    ).toEqual({
      kind: 'modified',
      hunks: [
        { start: 2, removed: ['old'], added: ['new'] },
        { start: 6, removed: [], added: ['one', 'two'] },
        { start: 12, removed: ['gone', 'too'], added: [] },
      ],
    })
  })

  it('puts lines removed from the start of the file before line 1', () => {
    expect(parseGitFileDiff(diff('@@ -1,2 +0,0 @@', '-a', '-b'))).toEqual({
      kind: 'modified',
      hunks: [{ start: 1, removed: ['a', 'b'], added: [] }],
    })
  })

  it('keeps content that looks like a diff header', () => {
    expect(
      parseGitFileDiff(
        diff('@@ -3,2 +3 @@', '--- a/x', '-@@ -1 +1 @@', '+++ b/x', '@@ -9 +8,0 @@', '-z'),
      ),
    ).toEqual({
      kind: 'modified',
      hunks: [
        { start: 3, removed: ['-- a/x', '@@ -1 +1 @@'], added: ['++ b/x'] },
        { start: 9, removed: ['z'], added: [] },
      ],
    })
  })

  it('drops the CR of a CRLF line, the byte order mark and the no-newline note', () => {
    expect(
      parseGitFileDiff(
        diff(
          '@@ -1 +1 @@',
          '-\uFEFFa\r',
          '+\uFEFFb\r',
          '@@ -4 +4 @@',
          '-last',
          '\\ No newline at end of file',
          '+end',
          '\\ No newline at end of file',
        ),
      ),
    ).toEqual({
      kind: 'modified',
      hunks: [
        { start: 1, removed: ['a'], added: ['b'] },
        { start: 4, removed: ['last'], added: ['end'] },
      ],
    })
  })

  it.each([
    ['empty output', ''],
    ['a binary file', 'diff --git a/x b/x\nBinary files a/x and b/x differ\n'],
    ['a mode change', 'diff --git a/x b/x\nold mode 100644\nnew mode 100755\n'],
    ['a truncated hunk', diff('@@ -1,2 +1,2 @@', '-a')],
  ])('reads %s as no changes', (_name, output) => {
    expect(parseGitFileDiff(output)).toEqual({ kind: 'none' })
  })

  it('reads a file that the last commit does not have as added', () => {
    expect(
      parseGitFileDiff('diff --git a/n b/n\nnew file mode 100644\n@@ -0,0 +1 @@\n+n\n'),
    ).toEqual({ kind: 'added' })
  })

  it('reads a line that contains a lone CR as no changes', () => {
    // Git keeps `x\ry\rz` as one line. Monaco would split it, so the diff is dropped.
    expect(parseGitFileDiff(diff('@@ -1 +1,3 @@', '-x\ry\rz', '+x', '+y', '+z'))).toEqual({
      kind: 'none',
    })
  })
})

describe('parseGitFileState', () => {
  it.each([
    ['? new.txt', 'added'],
    ['? "za\\305\\274\\303\\263\\305\\202\\304\\207 \\"1\\".txt"', 'added'],
    ['1 A. N... 000000 100644 100644 0000 1111 staged.ts', 'added'],
    ['1 AM N... 000000 100644 100644 0000 1111 staged.ts', 'added'],
    ['1 .A N... 000000 000000 100644 0000 0000 intent.ts', 'added'],
    ['1 .M N... 100644 100644 100644 1111 1111 "za\\305\\274.ts"', 'changed'],
    ['u UU N... 100644 100644 100644 100644 1111 2222 3333 both.ts', 'changed'],
    // Removed from the index and ignored since; without an ignore rule Git adds a `?` line.
    ['1 D. N... 100644 000000 000000 1111 0000 .env', 'none'],
    ['1 D. N... 100644 000000 000000 1111 0000 .env\n? .env', 'added'],
    // The file sits in a repository of its own; it is not a new file of this one.
    ['? nested/', 'none'],
    ['? "nested \\305\\274/"', 'none'],
    ['', 'none'],
  ])('reads %s as %s', (output, state) => {
    expect(parseGitFileState(`${output}\n`)).toBe(state)
  })
})

describe('GitService.getFileChanges', () => {
  const MODIFIED = '1 .M N... 100644 100644 100644 1111 1111 src/app.ts\n'

  function result(stdout: string, exitCode = 0): GitStatusRunResult {
    return { stdout, stderr: '', exitCode }
  }

  it('reads one literal path without locks, external diff or text conversion', async () => {
    const run = vi.fn<GitStatusRunner>(async (args) =>
      args.includes('status') ? result(MODIFIED) : result(diff('@@ -1 +1 @@', '-a', '+b')),
    )
    await expect(new GitService({ run }).getFileChanges('D:/proj', 'src/app.ts')).resolves.toEqual({
      kind: 'modified',
      hunks: [{ start: 1, removed: ['a'], added: ['b'] }],
    })
    expect(run).toHaveBeenCalledTimes(2)
    for (const [args, cwd] of run.mock.calls) {
      expect(cwd).toBe('D:/proj')
      expect(args.slice(0, 2)).toEqual(['--no-optional-locks', '--literal-pathspecs'])
      expect(args.slice(-2)).toEqual(['--', 'src/app.ts'])
    }
    expect(run.mock.calls[1]?.[0]).toEqual(
      expect.arrayContaining(['diff', 'HEAD', '--unified=0', '--no-ext-diff', '--no-textconv']),
    )
  })

  it.each<[string, GitStatusRunner]>([
    ['a folder without a repository', async () => result('', 128)],
    ['a missing git', async () => Promise.reject(new Error('spawn git ENOENT'))],
    ['a failed diff', async (args) => (args.includes('status') ? result(MODIFIED) : result('', 1))],
  ])('degrades %s to no changes', async (_name, run) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      await expect(new GitService({ run }).getFileChanges('D:/proj', 'a.ts')).resolves.toEqual({
        kind: 'none',
      })
    } finally {
      warn.mockRestore()
    }
  })

  it('uses the remote runner of an SSH project and degrades its failure', async () => {
    const path = 'ssh://tomek@minipc/srv/app'
    const calls: GitRemoteRequest[] = []
    const run = vi.fn<GitStatusRunner>()
    const service = new GitService({
      run,
      projects: { get: () => ({ path }) },
      remote: async (request) => {
        calls.push(request)
        if (request.args.at(-1) === 'down.ts') throw new Error('offline')
        return request.args.includes('status')
          ? result(MODIFIED)
          : result(diff('@@ -1 +1 @@', '-a', '+b'))
      },
    })
    await expect(service.getFileChanges('ssh-1', 'src/app.ts')).resolves.toEqual({
      kind: 'modified',
      hunks: [{ start: 1, removed: ['a'], added: ['b'] }],
    })
    await expect(service.getFileChanges('ssh-1', 'down.ts')).resolves.toEqual({ kind: 'none' })
    expect(calls.every((call) => call.cwd === '/srv/app')).toBe(true)
    expect(calls[0]?.target).toEqual(parseSshTarget(path))
    expect(run).not.toHaveBeenCalled()
  })
})

describe('GitService.getFileChanges on a real repository', () => {
  let root = ''
  const git = (...args: string[]): void => {
    execFileSync(
      'git',
      ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args],
      {
        cwd: root,
        stdio: 'ignore',
        windowsHide: true,
      },
    )
  }
  const write = (path: string, text: string): void => writeFileSync(join(root, path), text)
  const changes = (path: string, folder = root) => new GitService().getFileChanges(folder, path)

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'nekode-file-changes-'))
    git('init', '-q')
    git('config', 'core.autocrlf', 'true')
    // User configuration that would break the parser if it leaked in.
    git('config', 'diff.interHunkContext', '9')
    git('config', 'color.ui', 'always')
    mkdirSync(join(root, 'sub'))
    write('.gitignore', 'ignored.txt\n')
    write('crlf.txt', 'one\r\ntwo\r\nthree\r\nfour\r\nfive\r\n')
    write('sub/[a] zażółć.txt', 'one\ntwo\n')
    write('clean.txt', 'same\n')
    git('add', '.')
    git('commit', '-q', '-m', 'first', '--no-gpg-sign')
  }, 30_000)

  afterAll(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('reports only the edited lines of a CRLF file', async () => {
    write('crlf.txt', 'one\r\nTWO\r\nthree\r\nfive\r\n')
    await expect(changes('crlf.txt')).resolves.toEqual({
      kind: 'modified',
      hunks: [
        { start: 2, removed: ['two'], added: ['TWO'] },
        { start: 4, removed: ['four'], added: [] },
      ],
    })
  }, 30_000)

  it('takes a path with pattern characters literally, also from a project in a subfolder', async () => {
    write('sub/[a] zażółć.txt', 'one\ntwo\nthree')
    const expected = { kind: 'modified', hunks: [{ start: 3, removed: [], added: ['three'] }] }
    await expect(changes('sub/[a] zażółć.txt')).resolves.toEqual(expected)
    await expect(changes('[a] zażółć.txt', join(root, 'sub'))).resolves.toEqual(expected)
  }, 30_000)

  it('tells untracked and staged files from unchanged and ignored ones', async () => {
    mkdirSync(join(root, 'fresh'), { recursive: true })
    write('fresh/new.txt', 'new\n')
    write('staged.txt', 'staged\n')
    write('ignored.txt', 'ignored\n')
    git('add', 'staged.txt')
    await expect(changes('fresh/new.txt')).resolves.toEqual({ kind: 'added' })
    await expect(changes('staged.txt')).resolves.toEqual({ kind: 'added' })
    await expect(changes('clean.txt')).resolves.toEqual({ kind: 'none' })
    await expect(changes('ignored.txt')).resolves.toEqual({ kind: 'none' })
  }, 30_000)

  it('reads a file that Git stopped tracking and ignores as unchanged', async () => {
    write('sub/local.env', 'A=1\n')
    git('add', 'sub/local.env')
    git('commit', '-q', '-m', 'local', '--no-gpg-sign')
    git('rm', '-q', '--cached', 'sub/local.env')
    write('sub/.gitignore', 'local.env\n')
    await expect(changes('sub/local.env')).resolves.toEqual({ kind: 'none' })
  }, 30_000)

  it('reads a new file before the first commit as added', async () => {
    const empty = mkdtempSync(join(tmpdir(), 'nekode-no-commit-'))
    try {
      execFileSync('git', ['init', '-q'], { cwd: empty, windowsHide: true })
      writeFileSync(join(empty, 'a.txt'), 'a\n')
      await expect(changes('a.txt', empty)).resolves.toEqual({ kind: 'added' })
    } finally {
      rmSync(empty, { recursive: true, force: true })
    }
  }, 30_000)
})
