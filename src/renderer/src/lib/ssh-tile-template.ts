// SSH session tile second line (spec ssh-session-tile-format): a user template
// with placeholders read from the parsed SSH target, the stored path, the
// working directory the shell reported (spec ssh-session-cwd Invariant 7), and
// the project and app names of the session.
// Pure: no IPC, filesystem or remote access.

import { type SshTarget, sshDestination } from '@shared/ssh-target'

export const DEFAULT_SSH_TILE_TEMPLATE = '{badge} {project} | {app}'
export const SSH_TILE_TEMPLATE_MAX_LENGTH = 200

/** Placeholders in legend order, each with its one-line description. */
export const SSH_TILE_PLACEHOLDERS = [
  { name: 'user', description: 'SSH user, empty when the location has none' },
  { name: 'host', description: 'Host name or address' },
  { name: 'port', description: 'Port number' },
  { name: 'destination', description: 'user@host, or host alone without a user' },
  { name: 'folder', description: 'Last folder of the remote path' },
  { name: 'path', description: 'Full remote path' },
  {
    name: 'cwd',
    description: 'Current shell folder: {folder}, {folder}/sub inside the project, else full path',
  },
  { name: 'cwdpath', description: 'Full current shell path, {path} until the shell reports one' },
  { name: 'project', description: 'Project name' },
  { name: 'app', description: 'Short agent name, or Terminal without an agent' },
  { name: 'badge', description: 'The SSH badge' },
] as const

type PlaceholderName = (typeof SSH_TILE_PLACEHOLDERS)[number]['name']

const NAMES = new Set<string>(SSH_TILE_PLACEHOLDERS.map((p) => p.name))
const TOKEN = /\{([^{}]*)\}/gu

export type SshTileSegment = { kind: 'text'; text: string } | { kind: 'badge' }

/** Session values a template can show besides the SSH target. */
export interface SshTileValues {
  project: string
  app: string
  /** Working directory the shell reported, absent until it reports one. */
  reportedCwd?: string
}

export type SshTileTemplateCheck = { ok: true; value: string } | { ok: false; message: string }

const PLACEHOLDER_LIST = `${SSH_TILE_PLACEHOLDERS.slice(0, -1)
  .map((p) => `{${p.name}}`)
  .join(', ')} or {${SSH_TILE_PLACEHOLDERS.at(-1)?.name}}`

/** Validates a template as typed; the accepted value is trimmed. */
export function validateSshTileTemplate(input: string): SshTileTemplateCheck {
  if (/[\r\n]/u.test(input)) return { ok: false, message: 'Use a single line.' }
  const value = input.trim()
  if (value.length > SSH_TILE_TEMPLATE_MAX_LENGTH) {
    return { ok: false, message: `Use at most ${SSH_TILE_TEMPLATE_MAX_LENGTH} characters.` }
  }
  for (const match of value.matchAll(TOKEN)) {
    if (!NAMES.has(match[1])) {
      return {
        ok: false,
        message: `Unknown placeholder ${match[0]}. Use ${PLACEHOLDER_LIST}.`,
      }
    }
  }
  if (/[{}]/u.test(value.replace(TOKEN, ''))) {
    return { ok: false, message: `Unpaired brace. Use ${PLACEHOLDER_LIST}.` }
  }
  return { ok: true, value }
}

/** Effective template: missing, blank or invalid stored values use the default. */
export function resolveSshTileTemplate(stored: string | null): string {
  if (stored === null || stored.trim().length === 0) return DEFAULT_SSH_TILE_TEMPLATE
  const checked = validateSshTileTemplate(stored)
  return checked.ok ? checked.value : DEFAULT_SSH_TILE_TEMPLATE
}

/** Warning for an invalid stored value, or null when it is missing, blank or valid. */
export function invalidStoredSshTileTemplate(stored: string | null): string | null {
  if (stored === null || stored.trim().length === 0) return null
  const checked = validateSshTileTemplate(stored)
  return checked.ok
    ? null
    : `The saved SSH tile format is invalid (${checked.message}) The default is used until you save a valid format.`
}

function lastSegment(path: string): string {
  return path.split('/').filter(Boolean).pop() ?? path
}

/** Path without trailing slashes; the root stays `/`. */
function trimTrailingSlash(path: string): string {
  const trimmed = path.replace(/\/+$/u, '')
  return trimmed.length === 0 ? '/' : trimmed
}

/**
 * `{cwd}`: the reported directory against the project path (spec
 * ssh-session-cwd Invariant 7). Segment-wise, so `/home/ab` is not inside
 * `/home/a`. The parsed project path is canonical: absolute, never the root,
 * no trailing slash.
 */
function cwdValue(target: SshTarget, reportedCwd: string | undefined): string {
  const folder = lastSegment(target.path)
  if (reportedCwd === undefined) return folder
  const project = target.path
  const cwd = trimTrailingSlash(reportedCwd)
  if (cwd === project) return folder
  if (cwd.startsWith(`${project}/`)) return `${folder}${cwd.slice(project.length)}`
  return cwd
}

function placeholderValue(name: PlaceholderName, target: SshTarget, values: SshTileValues): string {
  switch (name) {
    case 'user':
      return target.user ?? ''
    case 'host':
      return target.ipv6 ? `[${target.host}]` : target.host
    case 'port':
      return String(target.port)
    case 'destination':
      return sshDestination(target)
    case 'folder':
      return lastSegment(target.path)
    case 'path':
      return target.path
    case 'cwd':
      return cwdValue(target, values.reportedCwd)
    case 'cwdpath':
      return values.reportedCwd ?? target.path
    case 'project':
      return values.project
    case 'app':
      return values.app
    case 'badge':
      return ''
  }
}

/** Whether the template shows the reported directory (spec ssh-session-cwd Invariant 9). */
export function usesReportedCwd(template: string): boolean {
  for (const match of template.matchAll(TOKEN)) {
    if (match[1] === 'cwd' || match[1] === 'cwdpath') return true
  }
  return false
}

/**
 * Renders a valid template into text and badge segments. Adjacent text is
 * merged, the outer whitespace of the whole line is trimmed, and empty text
 * segments are dropped.
 */
export function renderSshTileTemplate(
  template: string,
  target: SshTarget,
  values: SshTileValues,
): SshTileSegment[] {
  const segments: SshTileSegment[] = []
  const pushText = (text: string): void => {
    const last = segments.at(-1)
    if (last?.kind === 'text') last.text += text
    else segments.push({ kind: 'text', text })
  }
  let index = 0
  for (const match of template.matchAll(TOKEN)) {
    pushText(template.slice(index, match.index))
    const name = match[1] as PlaceholderName
    if (name === 'badge') segments.push({ kind: 'badge' })
    else pushText(placeholderValue(name, target, values))
    index = match.index + match[0].length
  }
  pushText(template.slice(index))
  const first = segments[0]
  if (first?.kind === 'text') first.text = first.text.trimStart()
  const last = segments.at(-1)
  if (last?.kind === 'text') last.text = last.text.trimEnd()
  return segments.filter((segment) => segment.kind === 'badge' || segment.text.length > 0)
}
