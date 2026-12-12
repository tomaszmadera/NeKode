// Action row layout template (spec action-bar-layout): placeholders for the
// built-in buttons, the configurable actions and a spacer. Whitespace separates
// groups and `|` joins buttons into one group. Pure: no IPC or storage.

export const DEFAULT_ACTION_BAR_LAYOUT =
  '{newChat} {handoff}|{resume} {stop}|{continue} {copy}|{paste} {spacer} {actions}'
export const ACTION_BAR_LAYOUT_MAX_LENGTH = 200

/** Placeholders in legend order, each with its one-line description. */
export const ACTION_BAR_PLACEHOLDERS = [
  { name: 'newChat', description: 'New session button' },
  { name: 'handoff', description: 'Handoff button' },
  { name: 'resume', description: 'Resume button' },
  { name: 'stop', description: 'Stop button' },
  { name: 'continue', description: 'Continue button' },
  { name: 'copy', description: 'Copy button' },
  { name: 'paste', description: 'Paste button' },
  { name: 'actions', description: 'Your configured actions, in their configured order' },
  { name: 'spacer', description: 'Empty space that pushes what follows to the right' },
] as const

export type ActionBarPlaceholder = (typeof ACTION_BAR_PLACEHOLDERS)[number]['name']
export type ActionBarButton = Exclude<ActionBarPlaceholder, 'actions' | 'spacer'>

export type ActionBarEntry =
  | { kind: 'buttons'; buttons: ActionBarButton[] }
  | { kind: 'actions' }
  | { kind: 'spacer' }

export type ActionBarLayoutCheck =
  | { ok: true; value: string; entries: ActionBarEntry[] }
  | { ok: false; message: string }

const NAMES = new Set<string>(ACTION_BAR_PLACEHOLDERS.map((p) => p.name))
const TOKEN = /\{([^{}]*)\}/gu
const PLACEHOLDER_LIST =
  '{newChat}, {handoff}, {resume}, {stop}, {continue}, {copy}, {paste}, {actions} or {spacer}'

function fail(message: string): ActionBarLayoutCheck {
  return { ok: false, message }
}

/** Validates a template as typed and parses it; the accepted value is trimmed. */
export function validateActionBarLayout(input: string): ActionBarLayoutCheck {
  if (/[\r\n]/u.test(input)) return fail('Use a single line.')
  const value = input.trim()
  if (value.length > ACTION_BAR_LAYOUT_MAX_LENGTH) {
    return fail(`Use at most ${ACTION_BAR_LAYOUT_MAX_LENGTH} characters.`)
  }
  if (value.length === 0) return fail(`Add at least one placeholder: ${PLACEHOLDER_LIST}.`)
  const groups = value.replace(/\s*\|\s*/gu, '|').split(/\s+/u)
  const seen = new Set<string>()
  const entries: ActionBarEntry[] = []
  for (const group of groups) {
    const parts = group.split('|')
    if (parts.some((part) => part.length === 0)) {
      return fail('Each | must join two placeholders.')
    }
    const names: ActionBarPlaceholder[] = []
    for (const part of parts) {
      const matches = [...part.matchAll(TOKEN)]
      for (const match of matches) {
        if (!NAMES.has(match[1])) {
          return fail(`Unknown placeholder ${match[0]}. Use ${PLACEHOLDER_LIST}.`)
        }
      }
      const rest = part.replace(TOKEN, '')
      if (/[{}]/u.test(rest)) return fail(`Unpaired brace. Use ${PLACEHOLDER_LIST}.`)
      if (rest.length > 0) {
        return fail(
          `Text outside placeholders is not allowed: ${rest}. Use only placeholders, spaces and |.`,
        )
      }
      if (matches.length > 1) return fail('Separate placeholders with a space or |.')
      const name = matches[0][1] as ActionBarPlaceholder
      if (seen.has(name)) return fail(`{${name}} appears more than once.`)
      seen.add(name)
      names.push(name)
    }
    const single = names.find((name) => name === 'actions' || name === 'spacer')
    if (single !== undefined) {
      if (names.length > 1) return fail(`{${single}} cannot be joined with |.`)
      entries.push({ kind: single })
      continue
    }
    entries.push({ kind: 'buttons', buttons: names as ActionBarButton[] })
  }
  return { ok: true, value, entries }
}

/** Effective template: missing, blank or invalid stored values use the default. */
export function resolveActionBarLayout(stored: string | null): string {
  if (stored === null || stored.trim().length === 0) return DEFAULT_ACTION_BAR_LAYOUT
  const checked = validateActionBarLayout(stored)
  return checked.ok ? checked.value : DEFAULT_ACTION_BAR_LAYOUT
}

/** Warning for an invalid stored value, or null when it is missing, blank or valid. */
export function invalidStoredActionBarLayout(stored: string | null): string | null {
  if (stored === null || stored.trim().length === 0) return null
  const checked = validateActionBarLayout(stored)
  return checked.ok
    ? null
    : `The saved action bar layout is invalid (${checked.message}) The default is used until you save a valid layout.`
}

/**
 * Parsed entries of an effective template, which `resolveActionBarLayout`
 * already validated; an invalid one is a programming error.
 */
export function parseActionBarLayout(template: string): ActionBarEntry[] {
  const checked = validateActionBarLayout(template)
  if (!checked.ok) throw new Error(`Invalid action bar layout: ${checked.message}`)
  return checked.entries
}
