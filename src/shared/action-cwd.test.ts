import { posix, win32 } from 'node:path'
import { describe, expect, it } from 'vitest'
import { actionCwdError, isDatabaseCwd } from './action-cwd'

// Expected results: project-actions-file spec, Business rules (`cwd`), and
// Node's own `path.isAbsolute` of each platform.
describe('actionCwdError', () => {
  it.each([
    ['web', false],
    ['web/api', true],
    ['/srv/app', false],
    ['C:\\work', true],
  ])('accepts %j for the action file (windows: %s)', (cwd, windows) => {
    expect(actionCwdError(cwd, 'file', windows)).toBeNull()
  })

  it.each([
    ['../x', false],
    ['web/../../x', false],
    ['/srv/../etc', false],
    ['web\\api', true],
    ['C:work', true],
    ['C:\\work', false],
    ['ssh://host/srv', false],
  ])('refuses %j for the action file (windows: %s)', (cwd, windows) => {
    expect(actionCwdError(cwd, 'file', windows)).toMatch(/^Working directory must /)
  })

  it.each([
    ['/srv/app', false, true],
    ['C:\\work', true, true],
    ['web', false, false],
    ['web', true, false],
    ['/srv/../etc', false, false],
    ['C:\\work\\..\\x', true, false],
    ['C://work', true, false],
  ])('stores only an absolute path without .. in NeKode: %j', (cwd, windows, accepted) => {
    expect(actionCwdError(cwd, 'database', windows) === null).toBe(accepted)
  })

  it.each(['/a', '\\a', 'C:\\a', 'C:/a', 'C:a', 'a', './a'])('agrees with Node on %j', (path) => {
    expect(isDatabaseCwd(path, true)).toBe(win32.isAbsolute(path))
    expect(isDatabaseCwd(path, false)).toBe(posix.isAbsolute(path))
  })
})
