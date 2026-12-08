// SSH session tile second line (spec ssh-session-tile-format): a user template
// with placeholders read from the parsed SSH target and the stored path. Pure:
// no IPC, filesystem or remote access.

import { type SshTarget, sshDestination } from '@shared/ssh-target'

export const DEFAULT_SSH_TILE_TEMPLATE = '{destination}:{folder} {badge}'
export const SSH_TILE_TEMPLATE_MAX_LENGTH = 200

/** Placeholders in legend order, each with its one-line description. */
export const SSH_TILE_PLACEHOLDERS = [
  { name: 'user', description: 'SSH user, empty when the location has none' },
  { name: 'host', description: 'Host name or address' },
  { name: 'port', description: 'Port number' },
  { name: 'destination', description: 'user@host, or host alone without a user' },
  { name: 'folder', description: 'Last folder of the remote path' },
  { name: 'path', description: 'Full remote path' },
  { name: 'badge', description: 'The SSH badge' },
] as const

type PlaceholderName = (typeof SSH_TILE_PLACEHOLDERS)[number]['name']

const NAMES = new Set<string>(SSH_TILE_PLACEHOLDERS.map((p) => p.name))
const TOKEN = /\{([^{}]*)\}/gu

export type SshTileSegment = { kind: 'text'; text: string } | { kind: 'badge' }

export type SshTileTemplateCheck = { ok: true; value: string } | { ok: false; message: string }

const PLACEHOLDER_LIST = '{user}, {host}, {port}, {destination}, {folder}, {path} or {badge}'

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

function placeholderValue(name: PlaceholderName, target: SshTarget): string {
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
    case 'badge':
      return ''
  }
}

/**
 * Renders a valid template into text and badge segments. Adjacent text is
 * merged, the outer whitespace of the whole line is trimmed, and empty text
 * segments are dropped.
 */
export function renderSshTileTemplate(template: string, target: SshTarget): SshTileSegment[] {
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
    else pushText(placeholderValue(name, target))
    index = match.index + match[0].length
  }
  pushText(template.slice(index))
  const first = segments[0]
  if (first?.kind === 'text') first.text = first.text.trimStart()
  const last = segments.at(-1)
  if (last?.kind === 'text') last.text = last.text.trimEnd()
  return segments.filter((segment) => segment.kind === 'badge' || segment.text.length > 0)
}
