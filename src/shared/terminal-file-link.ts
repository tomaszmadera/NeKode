// Plain-text and file: URL shapes for terminal file links
// (docs/features/terminal-file-links/spec.md rules 3, 4 and 6). Existence and
// project containment stay in main; this module never touches the filesystem.

export interface SourcePosition {
  line: number
  column: number
}

export type SourcePositionInput = { line: number; column?: number }

export interface ClassifiedLink {
  start: number
  end: number
  text: string
  disposition: 'inside' | 'outside'
  relativePath: string | null
  canonicalPath: string
  position: SourcePosition | null
}

export interface ClassifiedLine {
  projectId: string | null
  links: ClassifiedLink[]
}

export interface TerminalOscSpan {
  start: number
  end: number
  url?: string
}

/** One place a path may start, quotes excluded. `scanEnd` is exclusive. */
export interface PathSpan {
  start: number
  scanEnd: number
}

export type FileUrlParse =
  | { kind: 'ok'; path: string }
  | { kind: 'malformed' }
  | { kind: 'not-file' }

/** A character that can continue an absolute path token. `:` is excluded so a drive letter stays a boundary. */
const PATH_CHAR = /[A-Za-z0-9._\\/-]/

const FILE_URL = /^file:/i
const DRIVE = /^[A-Za-z]:[\\/]/
const UNC = /^(?:\\\\|\/\/)wsl(?:\$|\.localhost)[\\/]/i
const POSITION_SUFFIX = /:([1-9]\d*)(?::([1-9]\d*))?$/
const MALFORMED_PERCENT = /%(?![0-9A-Fa-f]{2})/

/** A percent-encoded logical line can be much longer than its native paths. */
export const MAX_TERMINAL_LINK_TEXT = 128 * 1024

function isBoundary(line: string, index: number): boolean {
  if (index === 0) return true
  return !PATH_CHAR.test(line[index - 1] ?? '')
}

/**
 * Starts of absolute paths on one logical line. A matching quote pair limits
 * the scan to its inside. An unmatched quote ends the scan and is not part of
 * the path. A backtick is not a quote.
 */
export function findPathSpans(line: string): PathSpan[] {
  if (line.length > MAX_TERMINAL_LINK_TEXT) return []
  const spans: PathSpan[] = []
  let doubleQuote = line.length
  let singleQuote = line.length
  for (let index = line.length - 1; index >= 0; index -= 1) {
    if (line[index] === '"') doubleQuote = index
    if (line[index] === "'") singleQuote = index
    if (!isBoundary(line, index)) continue
    const rest = line.slice(index, index + '//wsl.localhost/'.length)
    const fileUrl = FILE_URL.test(rest)
    const unc = UNC.test(rest)
    const drive = DRIVE.test(rest)
    const driveSlash = /^[A-Za-z]:$/.test(line.slice(Math.max(0, index - 2), index))
    const linux = rest.startsWith('/') && !rest.startsWith('//') && !driveSlash
    if (!fileUrl && !unc && !drive && !linux) continue
    const previous = line[index - 1]
    const closer = previous === '"' ? doubleQuote : previous === "'" ? singleQuote : line.length
    spans.push({
      start: index,
      scanEnd: closer < line.length ? closer : Math.min(doubleQuote, singleQuote),
    })
  }
  return spans.reverse()
}

/**
 * A trailing `:line` or `:line:column` whose numbers are integers of at least 1.
 * `:0` and a non-numeric suffix stay part of the text. Existence decides whether
 * the suffix is a position or part of the file name.
 */
export function splitPositionSuffix(text: string): {
  path: string
  position: SourcePosition | null
} {
  const match = POSITION_SUFFIX.exec(text)
  if (match === null || match.index === undefined) return { path: text, position: null }
  const line = Number(match[1])
  const column = match[2] === undefined ? 1 : Number(match[2])
  if (!Number.isSafeInteger(line) || !Number.isSafeInteger(column)) {
    return { path: text, position: null }
  }
  return { path: text.slice(0, match.index), position: { line, column } }
}

/**
 * Percent-decodes a file URL once, ignoring the authority. A Windows pathname
 * `/E:/a.md` drops the leading slash.
 */
export function parseFileUrl(value: string): FileUrlParse {
  if (!FILE_URL.test(value)) return { kind: 'not-file' }
  if (MALFORMED_PERCENT.test(value)) return { kind: 'malformed' }
  try {
    const url = new URL(value)
    const path = decodeURIComponent(url.pathname)
    if (path.includes('\u0000')) return { kind: 'malformed' }
    return { kind: 'ok', path: path.replace(/^\/([A-Za-z]:(?:\/|$))/, '$1') }
  } catch {
    return { kind: 'malformed' }
  }
}
