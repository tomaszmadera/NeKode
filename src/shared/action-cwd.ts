// Lexical rule of an action's working directory, one for the action form and
// for main (project-actions-file spec Business rules). Main stays the
// authority: it checks again before every write.

const DRIVE = /^[A-Za-z]:/
const URL_LOCATION = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//

/** `path.isAbsolute` of the given platform, usable without Node. */
function isAbsoluteOn(windows: boolean, path: string): boolean {
  return windows ? /^(?:[\\/]|[A-Za-z]:[\\/])/.test(path) : path.startsWith('/')
}

function hasParentSegment(path: string): boolean {
  return path.split(/[\\/]+/).includes('..')
}

/**
 * Why `.nekode/actions.json` cannot hold this directory, or null: a relative
 * path with `/` separators and no `..`, or an absolute path. A path that
 * starts with `/`, `\` or a drive letter is judged as absolute.
 */
export function fileCwdProblem(cwd: string, windows: boolean): string | null {
  if (cwd.includes('\u0000')) return 'must not contain NUL characters'
  if (cwd.startsWith('/') || cwd.startsWith('\\') || DRIVE.test(cwd)) {
    if (!isAbsoluteOn(windows, cwd)) return 'must be an absolute path or a relative path'
    if (hasParentSegment(cwd)) return 'must not contain ".." segments'
    return null
  }
  if (cwd.trim().length === 0) return 'must be a non-empty path or null'
  if (cwd.includes('\\')) return 'must use "/" separators in a relative path'
  if (cwd.split('/').includes('..')) return 'must not contain ".." segments'
  return null
}

/** Whether NeKode's database can hold this directory: absolute, no `..`, no NUL. */
export function isDatabaseCwd(cwd: string, windows: boolean): boolean {
  return isAbsoluteOn(windows, cwd) && !cwd.includes('\u0000') && !hasParentSegment(cwd)
}

/** Message for the form field of a non-empty directory, or null when it can be saved. */
export function actionCwdError(
  cwd: string,
  target: 'file' | 'database',
  windows: boolean,
): string | null {
  // The IPC schema refuses anything shaped like a URL, also `C://work`.
  const url = URL_LOCATION.test(cwd)
  if (target === 'database')
    return !url && isDatabaseCwd(cwd, windows)
      ? null
      : 'Working directory must be an absolute path without "..".'
  if (url) return 'Working directory must be an absolute path or a path relative to the project.'
  const problem = fileCwdProblem(cwd, windows)
  return problem === null ? null : `Working directory ${problem}.`
}
