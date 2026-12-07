import type { ChatInfo } from '@shared/ipc-contract'

// Session titles (spec docs/features/session-titles/spec.md): the terminal
// title cleaning rule (Behaviour 4) and the label priority (Behaviour 1-2).

/** Longest cleaned terminal title kept for a label (spec Behaviour 4). */
export const TERMINAL_TITLE_MAX_LENGTH = 120

// biome-ignore lint/suspicious/noControlCharactersInRegex: the rule removes exactly these characters
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/g
// Leading spinner and status glyphs: Braille patterns, dingbats (✳ ✶ ✻ ✽ ✢ …),
// middle dot and asterisk, each followed by whitespace or the end of the title.
const LEADING_GLYPHS = /^(?:[⠀-⣿✀-➿·*]️?(?:\s+|$))+/u
// Whole-title paths only (spec Behaviour 4). Windows paths may hold spaces
// (`Program Files`), so a Windows title counts as a path unless it carries
// the ` - ` separator programs use to append their own text.
const WINDOWS_PATH = /^(?:[a-z]:|\\\\[^\\/\s]+)[\\/][^<>"|?*]*$/i
const POSIX_PATH = /^\/(?:[^\s/][^\s]*)?$/

function isPathOnly(title: string): boolean {
  if (WINDOWS_PATH.test(title)) return !title.includes(' - ')
  return POSIX_PATH.test(title)
}

/**
 * Cleans an OSC 0/2 title for display. Returns an empty string when nothing
 * usable remains, which clears the session's terminal title.
 */
export function cleanTerminalTitle(raw: string): string {
  let title = raw.replace(CONTROL_CHARACTERS, '').trim()
  title = title.replace(LEADING_GLYPHS, '').trim()
  if (title.length === 0 || isPathOnly(title)) return ''
  return Array.from(title).slice(0, TERMINAL_TITLE_MAX_LENGTH).join('').trimEnd()
}

/** Session-name rule of the session-labels spec (Behaviour 2). */
export function sessionNameLabel(chat: Pick<ChatInfo, 'name'>): string {
  return chat.name.replace(/^\[[^\]]+\](?:\s+|$)/, '').trim() || 'Terminal'
}

export type ChatLabelSource = 'custom' | 'task' | 'terminal' | 'session'

export interface ResolvedChatLabel {
  label: string
  source: ChatLabelSource
  /** `Task <ref>` when the ref exists but is not the label (spec Behaviour 2). */
  taskHint?: string
  /** `Terminal title: <title>` when a title exists but is not the label. */
  terminalHint?: string
}

/**
 * Resolves a session tile label by priority: manual name, Kanban ref,
 * cleaned terminal title, session name (spec Behaviour 1).
 */
export function resolveChatLabel(
  chat: Pick<ChatInfo, 'name' | 'taskRef' | 'customName'>,
  terminalTitle?: string,
): ResolvedChatLabel {
  const custom = chat.customName?.trim() ?? ''
  const taskRef = chat.taskRef?.trim() ?? ''
  const terminal = terminalTitle?.trim() ?? ''
  const resolved: ResolvedChatLabel =
    custom.length > 0
      ? { label: custom, source: 'custom' }
      : taskRef.length > 0
        ? { label: taskRef, source: 'task' }
        : terminal.length > 0
          ? { label: terminal, source: 'terminal' }
          : { label: sessionNameLabel(chat), source: 'session' }
  if (taskRef.length > 0 && resolved.source !== 'task') resolved.taskHint = `Task ${taskRef}`
  if (terminal.length > 0 && resolved.source !== 'terminal') {
    resolved.terminalHint = `Terminal title: ${terminal}`
  }
  return resolved
}
