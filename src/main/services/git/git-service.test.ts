import { emptyGitWorktree } from '@shared/ipc-contract'
import { describe, expect, it, vi } from 'vitest'
import type { GitStatusRunner } from './git-service'
import { GitService, parseGitFileStatuses, parseGitStatus } from './git-service'

// Git status parser fixtures (plan Stage 3): realistic `git status
// --porcelain=v2 --branch` output for clean, dirty, detached HEAD and
// no-commits repositories, plus the degraded non-repo / git-missing paths.
// Counts cover the UX-UI §16 status forms and hover details.

const LF = String.fromCharCode(10)
const CR = String.fromCharCode(13)

const FIXTURE_CLEAN = `# branch.oid 3b1075d9a2f1c4d6e8f0a1b2c3d4e5f6a7b8c9d0
# branch.head main
# branch.upstream origin/main
# branch.ab +0 -0
`

const FIXTURE_DIRTY = `# branch.oid 3b1075d9a2f1c4d6e8f0a1b2c3d4e5f6a7b8c9d0
# branch.head feature/meta-pixel
# branch.upstream origin/feature/meta-pixel
# branch.ab +1 -0
1 M. N...100644 100644 100644 1111111111111111 2222222222222222 src/app.ts
1 .D N...100644 100644 000000 3333333333333333 4444444444444444 old.ts
? untracked.txt
`

const FIXTURE_DETACHED = `# branch.oid 3b1075d9a2f1c4d6e8f0a1b2c3d4e5f6a7b8c9d0
# branch.head (detached)
`

const FIXTURE_NO_COMMITS_DIRTY = `# branch.oid (initial)
# branch.head main
? hello.txt
`

const FIXTURE_NO_COMMITS_CLEAN = `# branch.oid (initial)
# branch.head main
`

const FIXTURE_UNMERGED = `# branch.oid 3b1075d9a2f1c4d6e8f0a1b2c3d4e5f6a7b8c9d0
# branch.head main
u UU N...100644 100644 100644 100644 1111111111111111 2222222222222222 3333333333333333 conflict.txt
`

// A mixed worktree for the per-category counts behind the §16 hover details:
// modified 4 (incl. one rename), added 2, deleted 1, untracked 1, conflicts 1,
// ahead 3, behind 0.
const FIXTURE_COUNTS = `# branch.oid 3b1075d9a2f1c4d6e8f0a1b2c3d4e5f6a7b8c9d0
# branch.head main
# branch.upstream origin/main
# branch.ab +3 -0
1 M. N...100644 100644 100644 1111111111111111 2222222222222222 one.ts
1 MM N...100644 100644 100644 1111111111111111 2222222222222222 two.ts
1 .M N...100644 100644 100644 1111111111111111 2222222222222222 three.ts
2 R. N...100644 100644 100644 1111111111111111 2222222222222222 R100 four.ts	five.ts
1 A. N...100644 000000 000000 0000000000000000 2222222222222222 six.ts
1 A. N...100644 000000 000000 0000000000000000 2222222222222222 seven.ts
1 D. N...100644 100644 000000 1111111111111111 0000000000000000 eight.ts
? nine.txt
u UU N...100644 100644 100644 100644 1111111111111111 2222222222222222 3333333333333333 ten.txt
`

const expectedWorktree = (values: Partial<ReturnType<typeof emptyGitWorktree>>) => ({
  ...emptyGitWorktree(),
  ...values,
})

describe('parseGitStatus fixtures', () => {
  it('clean repository on main', () => {
    expect(parseGitStatus(FIXTURE_CLEAN)).toEqual({
      branch: 'main',
      dirty: false,
      worktree: expectedWorktree({}),
    })
  })

  it('dirty feature branch (modified, deleted and untracked entries)', () => {
    expect(parseGitStatus(FIXTURE_DIRTY)).toEqual({
      branch: 'feature/meta-pixel',
      dirty: true,
      worktree: expectedWorktree({ modified: 1, deleted: 1, untracked: 1, ahead: 1 }),
    })
  })

  it('detached HEAD', () => {
    expect(parseGitStatus(FIXTURE_DETACHED)).toEqual({
      branch: 'HEAD (detached)',
      dirty: false,
      worktree: expectedWorktree({}),
    })
  })

  it('no commits yet: branch still resolves, untracked files mark dirty', () => {
    expect(parseGitStatus(FIXTURE_NO_COMMITS_DIRTY)).toEqual({
      branch: 'main',
      dirty: true,
      worktree: expectedWorktree({ untracked: 1 }),
    })
    expect(parseGitStatus(FIXTURE_NO_COMMITS_CLEAN)).toEqual({
      branch: 'main',
      dirty: false,
      worktree: expectedWorktree({}),
    })
  })

  it('unmerged (conflict) entries mark the worktree dirty and count as conflicts', () => {
    expect(parseGitStatus(FIXTURE_UNMERGED)).toEqual({
      branch: 'main',
      dirty: true,
      worktree: expectedWorktree({ conflicts: 1 }),
    })
  })

  it('counts per category and ahead/behind (UX-UI §16 hover details)', () => {
    expect(parseGitStatus(FIXTURE_COUNTS)).toEqual({
      branch: 'main',
      dirty: true,
      worktree: expectedWorktree({
        modified: 4,
        added: 2,
        deleted: 1,
        untracked: 1,
        conflicts: 1,
        ahead: 3,
        behind: 0,
      }),
    })
  })

  it('empty or unusable output degrades to the no-git state', () => {
    const degraded = { branch: null, dirty: false, worktree: expectedWorktree({}) }
    expect(parseGitStatus('')).toEqual(degraded)
    expect(parseGitStatus('fatal: not a git repository')).toEqual(degraded)
    expect(parseGitStatus(`# branch.oid abc${LF}`)).toEqual(degraded)
  })

  it('tolerates CRLF output from the Windows git CLI', () => {
    const crlf = FIXTURE_CLEAN.split(LF).join(CR + LF)
    expect(parseGitStatus(crlf)).toEqual({
      branch: 'main',
      dirty: false,
      worktree: expectedWorktree({}),
    })
  })
})

describe('GitService (injected runner)', () => {
  const gitArgs = ['status', '--porcelain=v2', '--branch']

  function runnerWith(result: { stdout: string; stderr: string; exitCode: number }): {
    runner: GitStatusRunner
    calls: Array<{ args: string[]; cwd: string }>
  } {
    const calls: Array<{ args: string[]; cwd: string }> = []
    const runner: GitStatusRunner = (args, cwd) => {
      calls.push({ args, cwd })
      return Promise.resolve(result)
    }
    return { runner, calls }
  }

  it('runs the read-only porcelain command in the project directory', async () => {
    const { runner, calls } = runnerWith({ stdout: FIXTURE_CLEAN, stderr: '', exitCode: 0 })
    const service = new GitService({ run: runner })
    await expect(service.getStatus('D:/code/demo')).resolves.toEqual({
      branch: 'main',
      dirty: false,
      worktree: expectedWorktree({}),
    })
    expect(calls).toEqual([{ args: gitArgs, cwd: 'D:/code/demo' }])
  })

  it('non-repo exit degrades to "no git" instead of failing', async () => {
    const { runner } = runnerWith({
      stdout: '',
      stderr: 'fatal: not a git repository (or any of the parent directories): .git',
      exitCode: 128,
    })
    const service = new GitService({ run: runner })
    await expect(service.getStatus('D:/code/demo')).resolves.toEqual({
      branch: null,
      dirty: false,
      worktree: expectedWorktree({}),
    })
  })

  it('git missing (runner rejects) degrades to "no git"', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const service = new GitService({
      run: () => Promise.reject(new Error('spawn git ENOENT')),
    })
    await expect(service.getStatus('D:/code/demo')).resolves.toEqual({
      branch: null,
      dirty: false,
      worktree: expectedWorktree({}),
    })
    expect(warnSpy).toHaveBeenCalledWith(
      '[git] git:status failed for "D:/code/demo":',
      expect.any(Error),
    )
    warnSpy.mockRestore()
  })
})

// NEKODE-31 (spec Behaviour 16-19, Data/API): the per-path status map behind
// the file-tree decoration. Fixtures mirror `git status --porcelain=v2
// --ignored=traditional`: ordinary entries, staged adds, deletions, renames,
// unmerged entries, untracked files and collapsed untracked/ignored
// directories, plus Git's C-quoted paths.

const FIXTURE_FILE_STATUSES = [
  '# branch.oid 3b1075d9a2f1c4d6e8f0a1b2c3d4e5f6a7b8c9d0',
  '1 M. N... 100644 100644 100644 1111111111111111 2222222222222222 src/app.ts',
  '1 A. N... 100644 000000 000000 0000000000000000 2222222222222222 src/new.ts',
  '1 D. N... 100644 100644 000000 1111111111111111 0000000000000000 src/old.ts',
  '1 .M N... 100644 100644 100644 1111111111111111 2222222222222222 docs/readme.md',
  '2 R. N... 100644 100644 100644 1111111111111111 2222222222222222 R100 docs/renamed.md\tdocs/old-name.md',
  'u UU N... 100644 100644 100644 100644 1111111111111111 2222222222222222 3333333333333333 conflict.txt',
  '? an-untracked.txt',
  '? sub/inner/',
  '! debug.log',
  '! node_modules/',
].join(LF)

describe('parseGitFileStatuses fixtures', () => {
  it('maps each porcelain entry to its decoration kind', () => {
    expect(parseGitFileStatuses(FIXTURE_FILE_STATUSES)).toEqual({
      'src/app.ts': 'modified',
      'src/new.ts': 'added',
      'src/old.ts': 'modified',
      'docs/readme.md': 'modified',
      'docs/renamed.md': 'modified',
      'conflict.txt': 'conflict',
      'an-untracked.txt': 'untracked',
      'sub/inner': 'untracked',
      'debug.log': 'ignored',
      node_modules: 'ignored',
    })
  })

  it('unquotes C-quoted paths, treats plain spaces as literal, and strips the directory slash', () => {
    const quoted = [
      '? "quo\\"ted.txt"',
      '! "caf\\303\\251.log"',
      '? "a dir/"',
      '? plain with spaces.txt',
    ].join(LF)
    expect(parseGitFileStatuses(quoted)).toEqual({
      'quo"ted.txt': 'untracked',
      'café.log': 'ignored',
      'a dir': 'untracked',
      'plain with spaces.txt': 'untracked',
    })
  })

  it('keeps the whole path when it contains a space (markers 1, 2 and u)', () => {
    // `git status --porcelain=v2` separates fields with single spaces and
    // does not quote a plain space, so the path is what follows the fixed
    // field run (ten fields for `u`), never `split(' ', N)`.
    const spaced = [
      '1 .M N... 100644 100644 100644 1111111111111111 2222222222222222 my file.txt',
      '2 R. N... 100644 100644 100644 1111111111111111 2222222222222222 R100 new name.txt\tdocs/old name.txt',
      'u UU N... 100644 100644 100644 100644 1111111111111111 2222222222222222 3333333333333333 my conflict.txt',
    ].join(LF)
    expect(parseGitFileStatuses(spaced)).toEqual({
      'my file.txt': 'modified',
      'new name.txt': 'modified',
      'my conflict.txt': 'conflict',
    })
  })

  it('tolerates CRLF output and stays empty on empty or unusable input', () => {
    expect(parseGitFileStatuses(FIXTURE_FILE_STATUSES.split(LF).join(CR + LF))).toEqual(
      parseGitFileStatuses(FIXTURE_FILE_STATUSES),
    )
    expect(parseGitFileStatuses('')).toEqual({})
    expect(parseGitFileStatuses('fatal: not a git repository')).toEqual({})
  })
})

describe('GitService file statuses (injected runner)', () => {
  const fileStatusArgs = ['status', '--porcelain=v2', '--ignored=traditional']

  it('runs the read-only porcelain command in the project directory', async () => {
    const calls: Array<{ args: string[]; cwd: string }> = []
    const service = new GitService({
      run: (args, cwd) => {
        calls.push({ args, cwd })
        return Promise.resolve({ stdout: FIXTURE_FILE_STATUSES, stderr: '', exitCode: 0 })
      },
    })
    await expect(service.getFileStatuses('D:/code/demo')).resolves.toEqual({
      'src/app.ts': 'modified',
      'src/new.ts': 'added',
      'src/old.ts': 'modified',
      'docs/readme.md': 'modified',
      'docs/renamed.md': 'modified',
      'conflict.txt': 'conflict',
      'an-untracked.txt': 'untracked',
      'sub/inner': 'untracked',
      'debug.log': 'ignored',
      node_modules: 'ignored',
    })
    expect(calls).toEqual([{ args: fileStatusArgs, cwd: 'D:/code/demo' }])
  })

  it('degrades to the empty map on a non-repository exit or a rejected runner', async () => {
    const nonRepo = new GitService({
      run: () =>
        Promise.resolve({
          stdout: '',
          stderr: 'fatal: not a git repository',
          exitCode: 128,
        }),
    })
    await expect(nonRepo.getFileStatuses('D:/code/demo')).resolves.toEqual({})
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const missing = new GitService({
      run: () => Promise.reject(new Error('spawn git ENOENT')),
    })
    await expect(missing.getFileStatuses('D:/code/demo')).resolves.toEqual({})
    expect(warnSpy).toHaveBeenCalledWith(
      '[git] git:fileStatuses failed for "D:/code/demo":',
      expect.any(Error),
    )
    warnSpy.mockRestore()
  })
})

// `git worktree list --porcelain` and `git rev-parse` output of Git 2.53 (spec
// left-panel, Project row, rule 30).
describe('GitService branches (injected runner)', () => {
  const HASH = '3b1075d9a2f1c4d6e8f0a1b2c3d4e5f6a7b8c9d0'
  const list = (...blocks: string[][]): string =>
    blocks.map((block) => [...block, '', ''].join(LF)).join('')
  const MAIN = ['worktree /work/app', `HEAD ${HASH}`, 'branch refs/heads/main']

  function branchesOf(worktrees: string, folder: string, folderExit = 0) {
    const calls: Array<{ args: string[]; cwd: string }> = []
    const service = new GitService({
      run: async (args, cwd) => {
        calls.push({ args, cwd })
        return args[0] === 'worktree'
          ? { stdout: worktrees, stderr: '', exitCode: 0 }
          : { stdout: folder, stderr: '', exitCode: folderExit }
      },
    })
    return { calls, result: service.getBranches('/link/app') }
  }

  it('reads linked, detached and locked worktrees and drops bare and prunable ones', async () => {
    const { calls, result } = branchesOf(
      list(
        MAIN,
        ['worktree /work/with space', `HEAD ${HASH}`, 'branch refs/heads/feat/a', 'locked usb'],
        ['worktree /work/detached', `HEAD ${HASH}`, 'detached'],
        [
          'worktree /work/gone',
          `HEAD ${HASH}`,
          'branch refs/heads/old',
          'prunable gitdir file points to non-existent location',
        ],
        ['worktree /work/store.git', 'bare'],
      ),
      ['/work/app', '', 'refs/heads/main', ''].join(LF),
    )
    await expect(result).resolves.toEqual({
      folder: '/work/app',
      worktrees: [
        { path: '/work/app', branch: 'main' },
        { path: '/work/with space', branch: 'feat/a' },
        { path: '/work/detached', branch: null },
      ],
    })
    // Read-only, and only in the project folder.
    expect(calls).toEqual([
      { args: ['worktree', 'list', '--porcelain'], cwd: '/link/app' },
      {
        args: ['rev-parse', '--show-toplevel', '--show-prefix', '--symbolic-full-name', 'HEAD'],
        cwd: '/link/app',
      },
    ])
  })

  it('gives the real path of a project folder below the top level', async () => {
    const { result } = branchesOf(
      list(MAIN),
      ['/work/app', 'packages/ui/', 'refs/heads/main', ''].join(LF),
    )
    expect((await result).folder).toBe('/work/app/packages/ui')
  })

  it('reads a branch without a commit, where rev-parse fails after the folder', async () => {
    const { result } = branchesOf(list(MAIN), ['/work/app', '', 'HEAD', ''].join(LF), 128)
    await expect(result).resolves.toEqual({
      folder: '/work/app',
      worktrees: [{ path: '/work/app', branch: 'main' }],
    })
  })

  it('keeps the linked worktrees of a bare repository', async () => {
    const { result } = branchesOf(
      list(
        ['worktree /work/store.git', 'bare'],
        ['worktree /work/a', `HEAD ${HASH}`, 'branch refs/heads/feat/a'],
      ),
      '',
      128,
    )
    await expect(result).resolves.toEqual({
      folder: null,
      worktrees: [{ path: '/work/a', branch: 'feat/a' }],
    })
  })

  it.each([
    ['refs/heads/feat/sub', 'feat/sub'],
    ['HEAD', null],
  ])('adds the work folder of a submodule on %s', async (ref, branch) => {
    const { result } = branchesOf(
      list(['worktree /work/super/.git/modules/sub', `HEAD ${HASH}`, 'branch refs/heads/feat/sub']),
      ['/work/super/sub', '', ref, ''].join(LF),
    )
    const { folder, worktrees } = await result
    expect(folder).toBe('/work/super/sub')
    expect(worktrees).toContainEqual({ path: '/work/super/sub', branch })
  })

  it('gives no worktrees outside a repository, without a second read, or without Git', async () => {
    const run = vi.fn<GitStatusRunner>(async () => ({
      stdout: '',
      stderr: 'fatal: not a git repository',
      exitCode: 128,
    }))
    const none = { folder: null, worktrees: [] }
    await expect(new GitService({ run }).getBranches('D:/code/demo')).resolves.toEqual(none)
    expect(run).toHaveBeenCalledTimes(1)
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const missing = new GitService({ run: () => Promise.reject(new Error('spawn git ENOENT')) })
    await expect(missing.getBranches('D:/code/demo')).resolves.toEqual(none)
    expect(warnSpy).toHaveBeenCalledTimes(1)
    warnSpy.mockRestore()
  })
})

describe('GitService project boundary (projectId resolution)', () => {
  const runner = vi.fn(() =>
    Promise.resolve({
      stdout: `# branch.oid 3b1075d9a2f1c4d6e8f0a1b2c3d4e5f6a7b8c9d0
# branch.head main
`,
      stderr: '',
      exitCode: 0,
    }),
  )
  const projects = {
    get: (id: string) => (id === 'proj-valid' ? { path: 'D:/projects/valid' } : null),
  }

  it('resolves projectId to project.path and runs in that directory', async () => {
    const service = new GitService({ run: runner, projects })
    await service.getStatus('proj-valid')
    expect(runner).toHaveBeenCalledWith(
      ['status', '--porcelain=v2', '--branch'],
      'D:/projects/valid',
    )
  })

  it('rejects unknown projectId with not_found and never invokes runner', async () => {
    const calls: string[] = []
    const service = new GitService({
      run: (_args, cwd) => {
        calls.push(cwd)
        return Promise.resolve({ stdout: '', stderr: '', exitCode: 0 })
      },
      projects,
    })
    await expect(service.getStatus('proj-unknown')).rejects.toThrow(/Project not found/)
    await expect(service.getFileStatuses('proj-unknown')).rejects.toThrow(/Project not found/)
    await expect(service.getBranches('proj-unknown')).rejects.toThrow(/Project not found/)
    expect(calls).toHaveLength(0)
  })

  it('logs warning when runner returns unexpected non-zero exit code', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const service = new GitService({
      run: () => Promise.resolve({ stdout: '', stderr: 'fatal: locked', exitCode: 1 }),
    })
    await service.getStatus('D:/code/demo')
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining(
        '[git] git:status exited with code 1 for "D:/code/demo": fatal: locked',
      ),
    )
    warnSpy.mockRestore()
  })
})

describe('GitService.sync (NEKODE-1)', () => {
  const projects = {
    get: (id: string) => (id === 'p1' ? { path: 'D:/projects/repo' } : null),
  }

  it('runs git pull, git push, and git push --tags in sequence on success', async () => {
    const executed: Array<{ args: string[]; cwd: string }> = []
    const runner: GitStatusRunner = vi.fn().mockImplementation((args, cwd) => {
      executed.push({ args, cwd })
      return Promise.resolve({ stdout: 'ok', stderr: '', exitCode: 0 })
    })

    const service = new GitService({ run: runner, projects })
    await service.sync('p1')

    expect(executed).toEqual([
      { args: ['pull', '--no-edit'], cwd: 'D:/projects/repo' },
      { args: ['push'], cwd: 'D:/projects/repo' },
      { args: ['push', '--tags'], cwd: 'D:/projects/repo' },
    ])
  })

  it('stops immediately when git pull fails and does not execute push or push --tags', async () => {
    const executed: string[][] = []
    const runner: GitStatusRunner = vi.fn().mockImplementation((args) => {
      executed.push(args)
      if (args[0] === 'pull') {
        return Promise.resolve({
          stdout: '',
          stderr: 'fatal: could not read Username',
          exitCode: 1,
        })
      }
      return Promise.resolve({ stdout: '', stderr: '', exitCode: 0 })
    })

    const service = new GitService({ run: runner, projects })
    await expect(service.sync('p1')).rejects.toThrow(
      /git pull failed: fatal: could not read Username/,
    )
    expect(executed).toEqual([['pull', '--no-edit']])
  })

  it('stops immediately when git push fails and does not execute push --tags', async () => {
    const executed: string[][] = []
    const runner: GitStatusRunner = vi.fn().mockImplementation((args) => {
      executed.push(args)
      if (args[0] === 'push' && args.length === 1) {
        return Promise.resolve({
          stdout: '',
          stderr: 'error: failed to push some refs',
          exitCode: 1,
        })
      }
      return Promise.resolve({ stdout: '', stderr: '', exitCode: 0 })
    })

    const service = new GitService({ run: runner, projects })
    await expect(service.sync('p1')).rejects.toThrow(
      /git push failed: error: failed to push some refs/,
    )
    expect(executed).toEqual([['pull', '--no-edit'], ['push']])
  })

  it('throws AppError with code git_error when git push --tags fails', async () => {
    const runner: GitStatusRunner = vi.fn().mockImplementation((args) => {
      if (args[0] === 'push' && args[1] === '--tags') {
        return Promise.resolve({ stdout: '', stderr: 'error: tag push rejected', exitCode: 1 })
      }
      return Promise.resolve({ stdout: '', stderr: '', exitCode: 0 })
    })

    const service = new GitService({ run: runner, projects })
    await expect(service.sync('p1')).rejects.toMatchObject({
      code: 'git_error',
      channel: 'git:sync',
      message: expect.stringContaining('git push --tags failed: error: tag push rejected'),
    })
  })

  it('dispatches sync to runner with WSL UNC path when project is in WSL', async () => {
    const executed: Array<{ args: string[]; cwd: string }> = []
    const runner: GitStatusRunner = vi.fn().mockImplementation((args, cwd) => {
      executed.push({ args, cwd })
      return Promise.resolve({ stdout: '', stderr: '', exitCode: 0 })
    })
    const wslProjects = {
      get: (id: string) => (id === 'p-wsl' ? { path: '\\\\wsl$\\Ubuntu\\home\\user\\repo' } : null),
    }
    const service = new GitService({ run: runner, projects: wslProjects })
    await service.sync('p-wsl')
    expect(executed).toEqual([
      { args: ['pull', '--no-edit'], cwd: '\\\\wsl$\\Ubuntu\\home\\user\\repo' },
      { args: ['push'], cwd: '\\\\wsl$\\Ubuntu\\home\\user\\repo' },
      { args: ['push', '--tags'], cwd: '\\\\wsl$\\Ubuntu\\home\\user\\repo' },
    ])
  })

  it('rejects a concurrent sync for the same project while allowing another project', async () => {
    let releasePull!: (result: { stdout: string; stderr: string; exitCode: number }) => void
    const pendingPull = new Promise<{ stdout: string; stderr: string; exitCode: number }>(
      (resolve) => {
        releasePull = resolve
      },
    )
    const runner = vi
      .fn<GitStatusRunner>()
      .mockImplementation((args, cwd) =>
        cwd === 'D:/p1' && args[0] === 'pull'
          ? pendingPull
          : Promise.resolve({ stdout: '', stderr: '', exitCode: 0 }),
      )
    const service = new GitService({
      run: runner,
      projects: { get: (id) => ({ path: `D:/${id}` }) },
    })
    const first = service.sync('p1')
    await expect(service.sync('p1')).rejects.toMatchObject({
      code: 'conflict',
      channel: 'git:sync',
    })
    await service.sync('p2')
    expect(runner.mock.calls.filter(([, cwd]) => cwd === 'D:/p1')).toHaveLength(1)
    expect(runner.mock.calls.filter(([, cwd]) => cwd === 'D:/p2')).toHaveLength(3)
    releasePull({ stdout: '', stderr: '', exitCode: 0 })
    await first
    await service.sync('p1')
    expect(runner.mock.calls.filter(([, cwd]) => cwd === 'D:/p1')).toHaveLength(6)
  })

  it.each(['exit failure', 'runner rejection'])(
    'releases the project after %s',
    async (failure) => {
      const runner = vi
        .fn<GitStatusRunner>()
        .mockImplementationOnce(() =>
          failure === 'exit failure'
            ? Promise.resolve({ stdout: '', stderr: 'failed', exitCode: 1 })
            : Promise.reject(new Error('runner failed')),
        )
        .mockResolvedValue({ stdout: '', stderr: '', exitCode: 0 })
      const service = new GitService({ run: runner, projects })
      await expect(service.sync('p1')).rejects.toThrow()
      await service.sync('p1')
      expect(runner).toHaveBeenCalledTimes(4)
    },
  )

  it('rejects unknown projectId with not_found and does not run any commands', async () => {
    const runner = vi.fn()
    const service = new GitService({ run: runner, projects })
    await expect(service.sync('unknown')).rejects.toThrow(/Project not found/)
    expect(runner).not.toHaveBeenCalled()
  })
})
