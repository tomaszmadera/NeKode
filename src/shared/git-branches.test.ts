import { describe, expect, it } from 'vitest'
import type { GitBranches } from './contracts/git-contract'
import {
  branchOfFolder,
  isBranchName,
  mainBranchesError,
  parseMainBranches,
  resolveMainBranches,
} from './git-branches'

// Spec left-panel, Project row, rules 30 and 33-35.
describe('main branch lists', () => {
  // Results of `git check-ref-format --branch <name>` in Git 2.53.
  it.each([
    'main',
    'feat/order-filters',
    'a.b',
    'a./b',
    'a@b',
    '@',
    '@/a',
    'a]',
    'a-',
    'refs/heads/x',
    'gałąź',
    'head',
    'a.lockx',
  ])('accepts the branch name %s', (name) => {
    expect(isBranchName(name)).toBe(true)
  })

  it.each([
    'feat/',
    'release/*',
    'a b',
    '-x',
    'HEAD',
    'a..b',
    'a.lock',
    'a.lock/b',
    '.a',
    'a/.b',
    'a//b',
    '/a',
    'a.',
    'a@{b',
    'a\\b',
    'a~1',
    'a^',
    'a:b',
    'a?',
    'a[b',
    'a\tb',
    'a\u007fb',
  ])('rejects %j, which Git does not allow', (name) => {
    expect(isBranchName(name)).toBe(false)
  })

  it('reads names separated with commas once each and keeps their case', () => {
    expect(parseMainBranches(' main,, Main , main,release/1 ')).toEqual([
      'main',
      'Main',
      'release/1',
    ])
    expect(parseMainBranches(' , ')).toEqual([])
  })

  it('names the first invalid branch', () => {
    expect(mainBranchesError('main, feat/, a b')).toBe(
      '"feat/" is not a branch name. Enter full names separated with commas.',
    )
    expect(mainBranchesError('')).toBeNull()
  })

  it('uses the project list, then the app list, then the default', () => {
    expect([...resolveMainBranches('trunk', 'stable')]).toEqual(['trunk'])
    expect([...resolveMainBranches('', 'stable')]).toEqual(['stable'])
    expect([...resolveMainBranches(undefined, '')]).toEqual(['main', 'master', 'develop'])
  })
})

describe('branchOfFolder', () => {
  const repository: GitBranches = {
    folder: '/work/app',
    worktrees: [
      { path: '/work/app', branch: 'main' },
      { path: '/work/app/.worktrees/a', branch: 'feat/a' },
      { path: '/work/app/.worktrees/detached', branch: null },
      { path: '/work/app-b', branch: 'feat/b' },
    ],
  }
  const branch = (reported?: string) => branchOfFolder(repository, '/work/app', reported)

  it('takes the longest worktree that holds the folder, by whole segments', () => {
    expect(branch()).toBe('main')
    expect(branch('/work/app/src')).toBe('main')
    expect(branch('/work/app/.worktrees/a/src/')).toBe('feat/a')
    expect(branch('/work/app-b')).toBe('feat/b')
    expect(branch('/work/app-c')).toBeNull()
    expect(branch('/work')).toBeNull()
    expect(branch('/WORK/app')).toBeNull()
  })

  it('gives no branch in a detached worktree inside another one', () => {
    expect(branch('/work/app/.worktrees/detached/src')).toBeNull()
  })

  it('follows a symlinked project folder to the real path Git gives', () => {
    const linked = (reported?: string) => branchOfFolder(repository, '/home/me/app', reported)
    expect(linked()).toBe('main')
    expect(linked('/home/me/app/.worktrees/a')).toBe('feat/a')
    expect(linked('/work/app/src')).toBe('main')
    expect(linked('/home/me/application')).toBeNull()
  })

  it('compares drive-letter paths without case and with either slash', () => {
    const windows: GitBranches = {
      folder: 'C:/Work/App',
      worktrees: [
        { path: 'C:/Work/App', branch: 'main' },
        { path: 'C:/Work/App-b', branch: 'feat/b' },
      ],
    }
    expect(branchOfFolder(windows, 'c:\\work\\app', '/C:/work/APP/src')).toBe('main')
    expect(branchOfFolder(windows, 'c:\\work\\app', 'C:\\Work\\app-B')).toBe('feat/b')
    expect(branchOfFolder(windows, 'c:\\work\\app', '/c/work/app')).toBeNull()
  })

  it.each([
    ['SSH', 'ssh://me@host/home/me/app'],
    ['WSL', '\\\\wsl$\\Ubuntu\\home\\me\\app'],
  ])('uses the folder on the machine of the project for %s', (_kind, path) => {
    expect(branchOfFolder(repository, path, '/home/me/app/.worktrees/a')).toBe('feat/a')
  })

  it('gives no branch without a repository', () => {
    const none: GitBranches = { folder: null, worktrees: [] }
    expect(branchOfFolder(none, '/work/app')).toBeNull()
    expect(branchOfFolder(none, '/work/app', '/work/app')).toBeNull()
  })
})
